# ponder-ops console

The operator console for `ponder-ops`: React, Vite and shadcn/ui (preset `b3ZzWABa5o`, Base UI, hugeicons). `embed.go` embeds the build output in `dist/` into the Go binary.

## Develop

1. Start the Go server on port 3501: `go run ./cmd/ponder-ops --config <config.toml> --listen 127.0.0.1:3501` (from `ops/`).
2. Start Vite: `npm install && npm run dev` (from `ops/web/`). Vite proxies `/api`, `/auth` and `/healthz` to the Go server, including the SSE streams. Set `PONDER_OPS_API` to use a different address.
3. Open `http://127.0.0.1:5173`. Or run the Go server with `--dev-web http://127.0.0.1:5173` and open the Go address, so the auth middleware also covers the pages.

## Build

`npm run build` type-checks (`tsc --noEmit`) and writes `dist/`. Then run `CGO_ENABLED=0 go build ./cmd/ponder-ops` from `ops/`.

Git tracks `dist/index.html` as a placeholder, so that `go build` works in a clean checkout without Node. Do not commit a built `dist/`. To restore the placeholder after a local build, run `git checkout -- ops/web/dist/index.html && rm -rf ops/web/dist/assets`.

## Rules

- `npm run lint` at the repository root checks this folder: no `any`, no unsafe casts from `any`, and no comments that turn off lint or type checks.
- `src/lib/api.ts` holds the API types. Keep them the same as the Go JSON (`ops/internal/store`, `ops/internal/config/public.go`, `ops/internal/api`).
- Add shadcn/ui components with `npx shadcn@latest add <name>`. Icons come from `@hugeicons/core-free-icons` through `src/lib/icons.ts`.
