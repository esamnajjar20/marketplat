package main

import (
	"testing"
	"time"

	"marketplat/apps/go-worker/internal/salesjobs"
)

func gazaTime(t *testing.T, value string) time.Time {
	t.Helper()
	location, err := time.LoadLocation("Asia/Gaza")
	if err != nil {
		t.Fatalf("load Asia/Gaza: %v", err)
	}
	parsed, err := time.ParseInLocation("2006-01-02 15:04", value, location)
	if err != nil {
		t.Fatalf("parse %q: %v", value, err)
	}
	return parsed
}

func dueJobNames(now time.Time) []string {
	location, err := time.LoadLocation("Asia/Gaza")
	if err != nil {
		panic(err)
	}
	due := dueSalesNotificationJobs(now, location)
	names := make([]string, 0, len(due))
	for _, job := range due {
		names = append(names, job.job)
	}
	return names
}

func TestDueSalesNotificationJobs(t *testing.T) {
	// 2026-12-06 is a Sunday; 2026-12-07 is a Monday.
	cases := []struct {
		at   string
		want []string
	}{
		{at: "2026-12-07 08:00", want: []string{salesjobs.OverdueInstallments}},
		{at: "2026-12-07 08:59", want: []string{salesjobs.OverdueInstallments}},
		{at: "2026-12-07 20:00", want: []string{salesjobs.DailyReminder}},
		{at: "2026-12-06 09:00", want: []string{salesjobs.DebtReminder, salesjobs.WeeklyReport}},
		{at: "2026-12-07 09:00", want: nil}, // Monday: Sunday-only jobs stay quiet
		{at: "2026-12-06 20:00", want: []string{salesjobs.DailyReminder}},
		{at: "2026-12-07 12:00", want: nil},
		{at: "2026-12-07 00:00", want: nil},
	}
	for _, tc := range cases {
		got := dueJobNames(gazaTime(t, tc.at))
		if len(got) != len(tc.want) {
			t.Errorf("at %s: got %v, want %v", tc.at, got, tc.want)
			continue
		}
		for i := range got {
			if got[i] != tc.want[i] {
				t.Errorf("at %s: got %v, want %v", tc.at, got, tc.want)
				break
			}
		}
	}
}

func TestSalesNotificationJobsHaveDistinctSharedLocks(t *testing.T) {
	seen := map[int64]string{}
	for _, job := range salesNotificationJobs {
		if other, ok := seen[job.lockID]; ok {
			t.Errorf("%s reuses the advisory lock of %s; locks must match the Express scripts one-to-one", job.job, other)
		}
		seen[job.lockID] = job.job
		if job.lockID == 0 {
			t.Errorf("%s has no advisory lock", job.job)
		}
	}
}
