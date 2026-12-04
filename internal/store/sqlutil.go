package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

type rowScanner interface {
	Scan(...any) error
}

type queryRunner interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func queryAll[T any](
	ctx context.Context, q queryRunner, op string,
	scan func(rowScanner) (T, error), query string, args ...any,
) ([]T, error) {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", op, err)
	}
	defer rows.Close()
	out := make([]T, 0)
	for rows.Next() {
		v, err := scan(rows)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", op, err)
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("%s: %w", op, err)
	}
	return out, nil
}

func queryOne[T any](
	ctx context.Context, q queryRunner, op string,
	scan func(rowScanner) (T, error), query string, args ...any,
) (T, error) {
	v, err := scan(q.QueryRowContext(ctx, query, args...))
	if errors.Is(err, sql.ErrNoRows) {
		var zero T
		return zero, ErrNotFound
	}
	if err != nil {
		var zero T
		return zero, fmt.Errorf("%s: %w", op, err)
	}
	return v, nil
}

func scanString(r rowScanner) (string, error) {
	var s string
	return s, r.Scan(&s)
}

func scanInt64(r rowScanner) (int64, error) {
	var v int64
	return v, r.Scan(&v)
}

type patchBuilder struct {
	sets []string
	args []any
}

func (p *patchBuilder) add(col string, val any) {
	p.sets = append(p.sets, col+" = ?")
	p.args = append(p.args, val)
}

func (p *patchBuilder) addNull(col string) {
	p.sets = append(p.sets, col+" = NULL")
}

func (p *patchBuilder) str(col string, v *string, emptyNull bool) {
	if v == nil {
		return
	}
	if emptyNull && *v == "" {
		p.addNull(col)
		return
	}
	p.add(col, *v)
}

func (p *patchBuilder) intVal(col string, v *int) {
	if v != nil {
		p.add(col, *v)
	}
}

func (p *patchBuilder) int64Val(col string, v *int64) {
	if v != nil {
		p.add(col, *v)
	}
}

func (p *patchBuilder) float64Val(col string, v *float64) {
	if v != nil {
		p.add(col, *v)
	}
}

func (p *patchBuilder) boolVal(col string, v *bool) {
	if v != nil {
		p.add(col, boolInt(*v))
	}
}

func (p *patchBuilder) nullableEmptyStr(col string, v *string) {
	if v == nil {
		return
	}
	var val any
	if *v != "" {
		val = *v
	}
	p.add(col, val)
}
