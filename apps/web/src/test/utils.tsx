import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_SETTINGS, type Habit, type Task } from "@theplanner/core";
import { render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { TaskEditorProvider } from "../components/TaskEditor";
import { ToastProvider } from "../components/Toast";
import type { AppState } from "../lib/api";
import { PlannerProvider, useAppState } from "../lib/store";

/** Wednesday 2026-03-04, 08:00 UTC. Tests fake only Date so timers stay real. */
export const NOW = new Date("2026-03-04T08:00:00Z");
export const TODAY = "2026-03-04";

export function makeTask(over: Partial<Task> = {}): Task {
  return {
    id: "t1", title: "Write report", projectId: null, estimate: 2, due: null, dueConfirmed: true,
    priority: 2, status: "todo", notBefore: null, notes: "", link: "", log: {},
    createdAt: "2026-03-01T00:00:00Z", doneAt: null, ...over,
  };
}

export function makeState(over: Partial<AppState> = {}): AppState {
  return {
    user: {
      id: "u1", email: "a@example.com", name: "Alex", createdAt: "2026-03-01T00:00:00Z",
      settings: { ...DEFAULT_SETTINGS, timezone: "UTC", weekdayHours: [4, 4, 4, 4, 4, 4, 4], dayStart: Array(7).fill("09:00"), overrides: {} },
    },
    projects: [{ id: "p1", name: "Cyber", color: "#3b82f6" }],
    tasks: [],
    habits: [] as Habit[],
    ...over,
  };
}

/** Feeds the planner provider from the (mocked) api.state, like App does. */
function Planner({ children }: { children: ReactNode }) {
  const { data } = useAppState();
  if (!data) return null;
  return <PlannerProvider state={data}><TaskEditorProvider>{children}</TaskEditorProvider></PlannerProvider>;
}

export function renderWithProviders(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <Planner>{ui}</Planner>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}
