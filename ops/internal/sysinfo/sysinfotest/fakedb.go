// Package sysinfotest has a fake sysinfo.DB for tests.
package sysinfotest

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"sync"

	"github.com/jackc/pgx/v5"
)

// FakeDB answers QueryRow by matching a substring of the SQL. Values are
// assigned to Scan's destinations in order; a nil value leaves a pointer
// destination nil (SQL NULL).
type FakeDB struct {
	mu      sync.Mutex
	answers []answer
	// Err, when set, is returned by every Scan.
	Err error
	// Queries holds every SQL text run, in order.
	Queries []string
}

type answer struct {
	match  string
	values []any
	err    error
}

// On makes queries containing match return values.
func (f *FakeDB) On(match string, values ...any) *FakeDB {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.answers = append(f.answers, answer{match: match, values: values})
	return f
}

// OnErr makes queries containing match fail with err.
func (f *FakeDB) OnErr(match string, err error) *FakeDB {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.answers = append(f.answers, answer{match: match, err: err})
	return f
}

// QueryRow implements sysinfo.DB.
func (f *FakeDB) QueryRow(_ context.Context, sql string, _ ...any) pgx.Row {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Queries = append(f.Queries, sql)
	if f.Err != nil {
		return row{err: f.Err}
	}
	for _, a := range f.answers {
		if strings.Contains(sql, a.match) {
			return row{values: a.values, err: a.err}
		}
	}
	return row{err: fmt.Errorf("fakedb: no answer for %q", sql)}
}

type row struct {
	values []any
	err    error
}

func (r row) Scan(dest ...any) error {
	if r.err != nil {
		return r.err
	}
	if len(dest) != len(r.values) {
		return fmt.Errorf("fakedb: %d destinations for %d values", len(dest), len(r.values))
	}
	for i, d := range dest {
		dv := reflect.ValueOf(d).Elem()
		if r.values[i] == nil {
			dv.Set(reflect.Zero(dv.Type()))
			continue
		}
		v := reflect.ValueOf(r.values[i])
		switch {
		case dv.Kind() == reflect.Interface:
			dv.Set(v)
		case v.Type().AssignableTo(dv.Type()):
			dv.Set(v)
		case dv.Kind() == reflect.Pointer && v.Type().AssignableTo(dv.Type().Elem()):
			p := reflect.New(dv.Type().Elem())
			p.Elem().Set(v)
			dv.Set(p)
		case v.CanConvert(dv.Type()):
			dv.Set(v.Convert(dv.Type()))
		default:
			return fmt.Errorf("fakedb: cannot scan %T into %s", r.values[i], dv.Type())
		}
	}
	return nil
}
