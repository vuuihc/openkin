package routines

import (
	"testing"
	"time"
)

func mustLoc(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Fatal(err)
	}
	return loc
}

func TestRecurrenceNextSchedules(t *testing.T) {
	ny := mustLoc(t, "America/New_York")
	shanghai := mustLoc(t, "Asia/Shanghai")

	cases := []struct {
		name   string
		rule   Recurrence
		after  time.Time
		want   time.Time
		wantOK bool
	}{
		{"daily same day before", Recurrence{Kind: RecurrenceDaily, Hour: 9, Minute: 0, TimeZone: "UTC"}, time.Date(2026, 4, 2, 8, 59, 0, 0, time.UTC), time.Date(2026, 4, 2, 9, 0, 0, 0, time.UTC), true},
		{"daily exact boundary advances", Recurrence{Kind: RecurrenceDaily, Hour: 9, Minute: 0, TimeZone: "UTC"}, time.Date(2026, 4, 2, 9, 0, 0, 0, time.UTC), time.Date(2026, 4, 3, 9, 0, 0, 0, time.UTC), true},
		{"weekdays fri to mon", Recurrence{Kind: RecurrenceWeekdays, Hour: 9, Minute: 0, TimeZone: "UTC"}, time.Date(2026, 4, 3, 9, 0, 0, 0, time.UTC), time.Date(2026, 4, 6, 9, 0, 0, 0, time.UTC), true},
		{"weekly sorted choice", Recurrence{Kind: RecurrenceWeekly, Weekdays: []int{5, 1}, Hour: 10, Minute: 30, TimeZone: "UTC"}, time.Date(2026, 4, 5, 12, 0, 0, 0, time.UTC), time.Date(2026, 4, 6, 10, 30, 0, 0, time.UTC), true},
		{"monthly clamp feb nonleap", Recurrence{Kind: RecurrenceMonthly, Days: []int{31}, Hour: 8, Minute: 0, TimeZone: "UTC"}, time.Date(2025, 1, 31, 9, 0, 0, 0, time.UTC), time.Date(2025, 2, 28, 8, 0, 0, 0, time.UTC), true},
		{"monthly clamp feb leap", Recurrence{Kind: RecurrenceMonthly, Days: []int{31, 15}, Hour: 8, Minute: 0, TimeZone: "UTC"}, time.Date(2024, 2, 16, 0, 0, 0, 0, time.UTC), time.Date(2024, 2, 29, 8, 0, 0, 0, time.UTC), true},
		{"minutes alignment with seconds", Recurrence{Kind: RecurrenceMinutes, Every: 15, TimeZone: "UTC"}, time.Date(2026, 4, 2, 9, 15, 1, 0, time.UTC), time.Date(2026, 4, 2, 9, 30, 0, 0, time.UTC), true},
		{"hours hand alignment", Recurrence{Kind: RecurrenceHours, Every: 4, TimeZone: "UTC"}, time.Date(2026, 4, 2, 4, 0, 0, 0, time.UTC), time.Date(2026, 4, 2, 8, 0, 0, 0, time.UTC), true},
		{"kolkata 30min offset", Recurrence{Kind: RecurrenceHours, Every: 2, TimeZone: "Asia/Kolkata"}, time.Date(2026, 4, 2, 1, 0, 0, 0, mustLoc(t, "Asia/Kolkata")), time.Date(2026, 4, 2, 2, 0, 0, 0, mustLoc(t, "Asia/Kolkata")), true},
		{"shanghai wall clock", Recurrence{Kind: RecurrenceDaily, Hour: 9, Minute: 0, TimeZone: "Asia/Shanghai"}, time.Date(2026, 4, 2, 0, 30, 0, 0, time.UTC), time.Date(2026, 4, 2, 9, 0, 0, 0, shanghai), true},
		{"dst spring forward hours skips 02:xx", Recurrence{Kind: RecurrenceHours, Every: 1, TimeZone: "America/New_York"}, time.Date(2026, 3, 8, 1, 0, 0, 0, ny), time.Date(2026, 3, 8, 3, 0, 0, 0, ny), true},
		{"dst fall back first 01:30", Recurrence{Kind: RecurrenceDaily, Hour: 1, Minute: 30, TimeZone: "America/New_York"}, time.Date(2026, 11, 1, 0, 30, 0, 0, ny), time.Date(2026, 11, 1, 5, 30, 0, 0, time.UTC), true},
		{"once before", Recurrence{Kind: RecurrenceOnce, At: time.Date(2026, 4, 2, 10, 0, 0, 0, time.UTC).UnixMilli()}, time.Date(2026, 4, 2, 9, 0, 0, 0, time.UTC), time.Date(2026, 4, 2, 10, 0, 0, 0, time.UTC), true},
		{"once after returns false", Recurrence{Kind: RecurrenceOnce, At: time.Date(2026, 4, 2, 10, 0, 0, 0, time.UTC).UnixMilli()}, time.Date(2026, 4, 2, 10, 0, 0, 0, time.UTC), time.Time{}, false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := tc.rule.Next(tc.after)
			if ok != tc.wantOK || (ok && !got.Equal(tc.want)) {
				t.Fatalf("Next=%v ok=%v, want %v ok=%v", got, ok, tc.want, tc.wantOK)
			}
		})
	}

	// DST spring-forward wall-clock period is 23h, not 24h.
	dstRule := Recurrence{Kind: RecurrenceDaily, Hour: 9, Minute: 0, TimeZone: "America/New_York"}
	if got := dstRule.period(time.Date(2026, 3, 7, 8, 0, 0, 0, ny)); got != 23*time.Hour {
		t.Fatalf("dst period=%v", got)
	}
	if sec := (Recurrence{Kind: RecurrenceHours, Every: 3, TimeZone: "UTC"}).NominalIntervalSeconds(time.Date(2026, 4, 2, 9, 0, 0, 0, time.UTC)); sec != 3*3600 {
		t.Fatalf("nominal=%d", sec)
	}
}

func TestRecurrenceParseAndValidate(t *testing.T) {
	if r, err := ParseRecurrence(""); err != nil || r != nil {
		t.Fatalf("empty=%v %v", r, err)
	}
	if r, err := ParseRecurrence("   "); err != nil || r != nil {
		t.Fatalf("blank=%v %v", r, err)
	}
	if r, err := ParseRecurrence(`{"kind":"hours","every":6,"time_zone":"UTC"}`); err != nil || r.Kind != RecurrenceHours {
		t.Fatalf("hours=%+v err=%v", r, err)
	}
	for _, raw := range []string{`{`, `{"kind":"unknown"}`} {
		if _, err := ParseRecurrence(raw); err == nil {
			t.Fatalf("raw %q should fail", raw)
		}
	}

	invalid := []Recurrence{
		{},
		{Kind: "yearly"},
		{Kind: RecurrenceDaily, Hour: -1},
		{Kind: RecurrenceDaily, Hour: 24},
		{Kind: RecurrenceDaily, Minute: -1},
		{Kind: RecurrenceDaily, Minute: 60},
		{Kind: RecurrenceDaily, Hour: 9, TimeZone: "Mars/Olympus"},
		{Kind: RecurrenceWeekly, Hour: 9},
		{Kind: RecurrenceWeekly, Hour: 9, Weekdays: []int{-1}},
		{Kind: RecurrenceWeekly, Hour: 9, Weekdays: []int{7}},
		{Kind: RecurrenceWeekly, Hour: 9, Weekdays: []int{1, 1}},
		{Kind: RecurrenceMonthly, Hour: 9},
		{Kind: RecurrenceMonthly, Hour: 9, Days: []int{0}},
		{Kind: RecurrenceMonthly, Hour: 9, Days: []int{32}},
		{Kind: RecurrenceMonthly, Hour: 9, Days: []int{5, 5}},
		{Kind: RecurrenceMinutes, Every: 0},
		{Kind: RecurrenceMinutes, Every: -5},
		{Kind: RecurrenceMinutes, Every: 61},
		{Kind: RecurrenceHours, Every: 0},
		{Kind: RecurrenceHours, Every: 25},
		{Kind: RecurrenceOnce, At: 0},
		{Kind: RecurrenceOnce, At: -1},
	}
	for i, r := range invalid {
		if err := r.Validate(); err == nil {
			t.Fatalf("invalid[%d] %+v should fail", i, r)
		}
	}

	valid := []Recurrence{
		{Kind: RecurrenceDaily, Hour: 9, Minute: 30},
		{Kind: RecurrenceWeekdays, Hour: 0, Minute: 0},
		{Kind: RecurrenceWeekly, Hour: 8, Weekdays: []int{1, 5}},
		{Kind: RecurrenceMonthly, Hour: 8, Days: []int{1, 31}},
		{Kind: RecurrenceMinutes, Every: 5},
		{Kind: RecurrenceHours, Every: 12},
		{Kind: RecurrenceOnce, At: 1700000000000},
	}
	for i, r := range valid {
		if err := r.Validate(); err != nil {
			t.Fatalf("valid[%d] %+v failed: %v", i, r, err)
		}
	}
}
