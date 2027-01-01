/**
 * Runs one piece of Python in Pyodide (CPython compiled to WebAssembly), inside a Deno
 * process with no permissions except reading Pyodide and the vendored packages. The
 * server starts a new process for each run (server/python/pyodide.ts), so a run cannot
 * see another run, and a kill ends everything it started.
 *
 * Adapted from LangChain's pyodide-sandbox (libs/pyodide-sandbox-js/main.ts, MIT, see
 * LICENSE.langchain), which adapted pyodide-worker-runner and pydantic-ai's
 * mcp-run-python. Kept from it: a fresh Deno process per run, deny-by-default
 * permissions, packages loaded from the code's imports, and state carried between runs
 * as a dill snapshot of the globals that the caller stores. Changed:
 *
 * - The request comes on stdin, not in argv, so code and files are not limited by argv size.
 * - No network and no write access: packages come from the cache that setup.sh fills.
 *   LangChain lets runs write to node_modules, so one run could change the packages of the next.
 * - Files: inputs are written to /work/inputs, and files in /work/outputs come back.
 *   Files elsewhere in /work are kept with the state.
 * - The reply line starts with a nonce from the request. Code can write to stdout itself,
 *   so the server takes only the line with the nonce.
 * - Python cannot see JavaScript globals (`jsglobals` is empty), and no host folder is
 *   mounted: the vendored packages are copied into memory. Both are walls behind Deno's
 *   permissions. (A write to a mounted folder was refused by Deno, but the refusal ended the run.)
 * - State keeps the variables as a dill dump of a dict, plus the modules they were
 *   imported as. LangChain's dill session load into __main__ fails in this Pyodide.
 */
import { loadPyodide, type PyodideInterface } from "pyodide";
import { vendorImports } from "./packages.ts";

type InFile = { path: string; base64: string };
type Request = {
	nonce: string;
	code: string;
	/** Inputs, written to /work/inputs before the code runs. */
	files?: InFile[];
	/** What an earlier run in this thread left: its globals and its files in /work. */
	state?: { globals?: string; imports?: string[]; files?: InFile[] };
	limits?: { maxOutputFiles?: number; maxOutputBytes?: number; maxStateBytes?: number };
};
type Reply = {
	ok: boolean;
	stdout: string;
	stderr: string;
	error?: string;
	outputs: InFile[];
	skippedOutputs: string[];
	state?: { globals?: string; imports: string[]; files: InFile[] };
	stateNote?: string;
	packages: string[];
};

const VENDOR = new URL("./vendor", import.meta.url).pathname;
const VENDOR_ZIP = `${VENDOR}/vendor.zip`;
/** Maximum user stdout/stderr accumulated per run before truncation. */
const MAX_OUTPUT_CHARS = 256 * 1024;
/** Vendored packages that another library imports dynamically without appearing in user code. */
const IMPLICIT_VENDOR_DEPS: Record<string, readonly string[]> = {
	pandas: ["openpyxl", "et_xmlfile", "tabulate"],
	openpyxl: ["et_xmlfile"],
};
/** Modules preloaded into sys.modules by standby warm workers (--preload) before stdin arrives. */
const PRELOAD_MODULES = ["dill", "numpy", "pandas", "matplotlib.pyplot", "openpyxl"] as const;

type BootedSandbox = {
	pyodide: PyodideInterface;
	loadedVendor: Set<string>;
};

class OutputBuffer {
	private chunks: string[] = [];
	private length = 0;
	private truncated = false;

	push(line: string) {
		if (this.truncated) return;
		const sep = this.chunks.length > 0 ? 1 : 0;
		const remaining = MAX_OUTPUT_CHARS - this.length - sep;
		if (remaining <= 0) {
			this.truncated = true;
			return;
		}
		if (line.length > remaining) {
			this.chunks.push(line.slice(0, remaining));
			this.length = MAX_OUTPUT_CHARS;
			this.truncated = true;
		} else {
			this.chunks.push(line);
			this.length += sep + line.length;
		}
	}

	toString() {
		const text = this.chunks.join("\n");
		return this.truncated ? `${text}\n[output truncated at ${MAX_OUTPUT_CHARS / 1024} KB]` : text;
	}

	clear() {
		this.chunks = [];
		this.length = 0;
		this.truncated = false;
	}
}

const HELPERS = `
import base64, importlib, sys, types

def _ponder_load_globals(data: str) -> None:
    """Restores what _ponder_dump_globals saved: the values, then the modules under the names the code gave them."""
    import dill
    saved = dill.loads(base64.b64decode(data))
    main = vars(sys.modules["__main__"])
    for alias, module in saved["modules"].items():
        main[alias] = importlib.import_module(module)
    main.update(saved["values"])

def _ponder_dump_globals(max_bytes: int):
    """The code's variables as a dill snapshot. Values that cannot be saved (a generator, an open file) are left out by name."""
    import dill
    values, modules, skipped = {}, {}, []
    for name, value in list(vars(sys.modules["__main__"]).items()):
        if name.startswith("_") or name in ("base64", "importlib", "sys", "types"):
            continue
        if isinstance(value, types.ModuleType):
            modules[name] = value.__name__
            continue
        try:
            if not _ponder_survives(value):
                raise ValueError(name)
            values[name] = value
        except Exception:
            skipped.append(name)
    data = dill.dumps({"values": values, "modules": modules})
    if len(data) > max_bytes:
        return None, sorted(values), skipped, []
    # The packages the kept values come from, such as docx for Pt or pandas for DataFrame:
    # loading the state imports them, so the next run must load their Pyodide packages first.
    packages = {_ponder_package(value) for value in values.values()} - {None}
    return base64.b64encode(data).decode(), sorted(values), skipped, sorted(set(modules.values()) | packages)

def _ponder_survives(value):
    """False for a number or text subclass that comes back changed, such as python-docx's
    Pt(11), which stores EMUs and is rebuilt as Pt(139700)."""
    import dill
    data = dill.dumps(value)
    if isinstance(value, (int, float, str)) and type(value) not in (int, float, str, bool):
        return dill.loads(data) == value
    return True

def _ponder_package(value):
    module = getattr(value, "__module__", None)
    if not isinstance(module, str):
        module = type(value).__module__
    top = module.split(".")[0]
    return None if top.startswith("_") or top in ("__main__", "builtins") or top not in sys.modules else top
`;

async function main() {
	// Pyodide logs package loading with console.log; only the reply goes to stdout.
	console.log = () => {};
	const stdout = new OutputBuffer();
	const stderr = new OutputBuffer();
	// Boot Pyodide and vendored packages BEFORE reading stdin so a pre-warmed worker
	// is already initialized and executes immediately once a request arrives.
	const preload = Deno.args.includes("--preload");
	let booted: BootedSandbox | undefined;
	let bootError: unknown;
	try {
		booted = await boot(stdout, stderr, preload);
	} catch (error) {
		bootError = error;
	}
	// Discard any boot-time output (such as matplotlib font-cache setup) before user code runs.
	stdout.clear();
	stderr.clear();

	const raw = await new Response(Deno.stdin.readable).text();
	if (!raw.trim()) return;
	const request: Request = JSON.parse(raw);
	const reply = booted
		? await run(booted, request, stdout, stderr)
		: {
				ok: false,
				stdout: "",
				stderr: "",
				error: `The sandbox could not start: ${message(bootError)}`,
				outputs: [],
				skippedOutputs: [],
				packages: [],
			};
	Deno.stdout.writeSync(new TextEncoder().encode(`${request.nonce}${JSON.stringify(reply)}\n`));
}

async function boot(stdout: OutputBuffer, stderr: OutputBuffer, preload: boolean): Promise<BootedSandbox> {
	const pyodide = await loadPyodide({
		stdout: (line) => stdout.push(line),
		stderr: (line) => stderr.push(line),
		jsglobals: {},
		env: { HOME: "/work", MPLBACKEND: "Agg" },
	});
	// Pure-Python packages from setup.sh: prefer single-read vendor.zip via zipimport,
	// falling back to lazy per-package copies when vendor.zip has not been built yet.
	const loadedVendor = loadVendorAtBoot(pyodide);
	pyodide.FS.mkdirTree("/work/inputs");
	pyodide.FS.mkdirTree("/work/outputs");
	pyodide.FS.chdir("/work");
	pyodide.runPython(HELPERS);
	if (preload) await preloadCore(pyodide, loadedVendor);
	return { pyodide, loadedVendor };
}

/** Preloads common data packages into sys.modules (not __main__) so standby runs start warm without polluting saved globals. */
async function preloadCore(pyodide: PyodideInterface, loadedVendor: Set<string>) {
	try {
		const imports = PRELOAD_MODULES.map((mod) => `import ${mod}`).join("\n");
		copyNeededVendor(pyodide, imports, loadedVendor);
		await pyodide.loadPackagesFromImports(imports, { messageCallback: () => {}, errorCallback: () => {} });
		pyodide.runPython(`for _m in ${JSON.stringify(PRELOAD_MODULES)}: importlib.import_module(_m)\ndel _m`);
	} catch {
		// Fall back to on-demand package loading in run() if a cached package is missing.
	}
}

async function run({ pyodide, loadedVendor }: BootedSandbox, request: Request, stdout: OutputBuffer, stderr: OutputBuffer): Promise<Reply> {
	const limits = { maxOutputFiles: 10, maxOutputBytes: 10 * 1024 * 1024, maxStateBytes: 20 * 1024 * 1024, ...request.limits };
	const reply: Reply = { ok: false, stdout: "", stderr: "", outputs: [], skippedOutputs: [], packages: [] };

	try {
		// /work: the state's files, then fresh inputs and an empty outputs folder.
		for (const file of request.state?.files ?? []) writeFile(pyodide, file);
		pyodide.FS.mkdirTree("/work/inputs");
		pyodide.FS.mkdirTree("/work/outputs");
		for (const file of request.files ?? []) writeFile(pyodide, file);
		pyodide.FS.chdir("/work");
	} catch (error) {
		return { ...reply, error: `The sandbox could not start: ${message(error)}` };
	}

	const helpers = pyodide.globals;
	try {
		// The code's imports and what its vendored imports need, dill, and the modules the
		// earlier runs imported, which the state refers to.
		const earlier = (request.state?.imports ?? []).map((module) => `import ${module}`);
		const code = [request.code, "import dill", ...earlier].join("\n");
		copyNeededVendor(pyodide, code, loadedVendor);
		const imports = [code, ...vendorImports(code)].join("\n");
		await pyodide.loadPackagesFromImports(imports, {
			messageCallback: (text) => {
				const loaded = text.match(/^Loaded (.+)$/);
				if (loaded) reply.packages.push(...loaded[1].split(", "));
			},
			errorCallback: (text) => stderr.push(text),
		});
		if (request.state?.globals) helpers.get("_ponder_load_globals")(request.state.globals);
		await pyodide.runPythonAsync(request.code);
		reply.ok = true;
	} catch (error) {
		reply.error = pythonError(error);
	}

	const outputs = collect(pyodide, "/work/outputs", limits.maxOutputFiles, limits.maxOutputBytes);
	reply.outputs = outputs.files;
	reply.skippedOutputs = outputs.skipped;

	// The state: what the next run in this thread starts with.
	try {
		const [globals, kept, skipped, imports] = helpers.get("_ponder_dump_globals")(limits.maxStateBytes).toJs() as [string | undefined, string[], string[], string[]];
		const files = collect(pyodide, "/work", 200, limits.maxStateBytes, ["/work/inputs", "/work/outputs"]);
		reply.state = { globals: globals ?? undefined, imports, files: files.files };
		const notes = [];
		if (!globals && kept.length) notes.push(`The variables were too large to keep (over ${limits.maxStateBytes / 1024 / 1024} MB).`);
		if (skipped.length) notes.push(`Not kept for the next run: ${skipped.join(", ")}.`);
		if (files.skipped.length) notes.push(`Files not kept: ${files.skipped.join(", ")}.`);
		if (notes.length) reply.stateNote = notes.join(" ");
	} catch (error) {
		reply.stateNote = `Nothing was kept for the next run: ${message(error)}`;
	}

	reply.stdout = stdout.toString();
	reply.stderr = stderr.toString();
	return reply;
}

/** Loads vendor/vendor.zip in one read if present, otherwise preloads dill for state snapshots. */
function loadVendorAtBoot(pyodide: PyodideInterface): Set<string> {
	const loaded = new Set<string>();
	let zipBytes: Uint8Array | undefined;
	try {
		zipBytes = Deno.readFileSync(VENDOR_ZIP);
	} catch {
		zipBytes = undefined;
	}
	if (zipBytes) {
		pyodide.FS.writeFile("/vendor.zip", zipBytes);
		const zipped = pyodide
			.runPython(
				`(lambda sys, zipfile: (sys.path.extend(["/vendor", "/vendor.zip"]), sys.setrecursionlimit(1000), sorted({n.split("/", 1)[0].removesuffix(".py") for n in zipfile.ZipFile("/vendor.zip").namelist()}))[-1])(__import__("sys"), __import__("zipfile"))`,
			)
			.toJs() as string[];
		for (const name of zipped) loaded.add(name);
		return loaded;
	}
	pyodide.runPython(`import sys; sys.path.append("/vendor"); sys.setrecursionlimit(1000)`);
	try {
		copyIn(pyodide, `${VENDOR}/dill`, "/vendor/dill");
		loaded.add("dill");
	} catch {
		// Let run() surface missing vendor directory if setup.sh was never run.
	}
	return loaded;
}

/** Lazily copies any unpacked vendored package referenced by the run (e.g. docx, or all imports when vendor.zip is absent). */
function copyNeededVendor(pyodide: PyodideInterface, source: string, loadedVendor: Set<string>) {
	let entries: Deno.DirEntry[];
	try {
		entries = [...Deno.readDirSync(VENDOR)];
	} catch {
		return;
	}
	const available = new Map<string, Deno.DirEntry>();
	for (const entry of entries) {
		if (entry.name === "bin" || entry.name === "__pycache__" || entry.name.startsWith(".") || entry.name.endsWith(".dist-info") || entry.name === "vendor.zip") continue;
		const pkg = entry.isFile && entry.name.endsWith(".py") ? entry.name.slice(0, -3) : entry.name;
		if (!loadedVendor.has(pkg)) available.set(pkg, entry);
	}
	if (available.size === 0) return;

	const needed = new Set<string>();
	for (const pkg of available.keys()) {
		if (new RegExp(`\\b${escapeRegExp(pkg)}\\b`).test(source)) needed.add(pkg);
	}
	for (const [trigger, deps] of Object.entries(IMPLICIT_VENDOR_DEPS)) {
		if (new RegExp(`\\b${escapeRegExp(trigger)}\\b`).test(source)) {
			for (const dep of deps) {
				if (available.has(dep)) needed.add(dep);
			}
		}
	}
	for (const pkg of [...needed]) {
		for (const dep of IMPLICIT_VENDOR_DEPS[pkg] ?? []) {
			if (available.has(dep)) needed.add(dep);
		}
	}
	for (const pkg of needed) {
		const entry = available.get(pkg);
		if (!entry) continue;
		if (entry.isDirectory) copyIn(pyodide, `${VENDOR}/${entry.name}`, `/vendor/${entry.name}`);
		else if (entry.isFile) {
			pyodide.FS.mkdirTree("/vendor");
			pyodide.FS.writeFile(`/vendor/${entry.name}`, Deno.readFileSync(`${VENDOR}/${entry.name}`));
		}
		loadedVendor.add(pkg);
	}
}

/** Copies a folder of the host into Pyodide's in-memory file system. */
function copyIn(pyodide: PyodideInterface, from: string, to: string) {
	pyodide.FS.mkdirTree(to);
	for (const entry of Deno.readDirSync(from)) {
		if (entry.isDirectory) {
			if (entry.name === "__pycache__" || entry.name === "tests") continue;
			copyIn(pyodide, `${from}/${entry.name}`, `${to}/${entry.name}`);
		} else if (entry.isFile) {
			pyodide.FS.writeFile(`${to}/${entry.name}`, Deno.readFileSync(`${from}/${entry.name}`));
		}
	}
}

function writeFile(pyodide: PyodideInterface, file: InFile) {
	const path = file.path.startsWith("/work/") ? file.path : `/work/${file.path}`;
	pyodide.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
	pyodide.FS.writeFile(path, fromBase64(file.base64));
}

/** The files under `root`, within a count and a total size; the rest by name in `skipped`. */
function collect(pyodide: PyodideInterface, root: string, maxFiles: number, maxBytes: number, exclude: string[] = []) {
	const files: InFile[] = [];
	const skipped: string[] = [];
	let total = 0;
	const walk = (dir: string) => {
		for (const name of pyodide.FS.readdir(dir)
			.filter((entry: string) => entry !== "." && entry !== "..")
			.sort()) {
			const path = `${dir}/${name}`;
			if (exclude.includes(path)) continue;
			const { mode, size } = pyodide.FS.stat(path);
			if (pyodide.FS.isDir(mode)) {
				walk(path);
				continue;
			}
			const relative = path.slice(root.length + 1);
			if (files.length >= maxFiles || total + size > maxBytes) {
				skipped.push(relative);
				continue;
			}
			files.push({ path: relative, base64: toBase64(pyodide.FS.readFile(path)) });
			total += size;
		}
	};
	walk(root);
	return { files, skipped };
}

type Base64Uint8ArrayConstructor = typeof Uint8Array & { fromBase64?: (base64: string) => Uint8Array };
type Base64Uint8Array = Uint8Array & { toBase64?: () => string };

function fromBase64(base64: string): Uint8Array {
	const ctor = Uint8Array as Base64Uint8ArrayConstructor;
	if (typeof ctor.fromBase64 === "function") return ctor.fromBase64(base64);
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function toBase64(bytes: Uint8Array): string {
	const withMethod = bytes as Base64Uint8Array;
	if (typeof withMethod.toBase64 === "function") return withMethod.toBase64();
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A Python error is its traceback, without the frames of Pyodide's own code. */
function pythonError(error: unknown) {
	const text = message(error);
	const lines = text.split("\n");
	const start = lines.findIndex((line) => line.includes('File "<exec>"'));
	return start > 0 ? ["Traceback (most recent call last):", ...lines.slice(start)].join("\n") : text;
}

function message(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

if (import.meta.main) {
	main().catch((error) => {
		console.error(`runner: ${message(error)}`);
		Deno.exit(1);
	});
}
