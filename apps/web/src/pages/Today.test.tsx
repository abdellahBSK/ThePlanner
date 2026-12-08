import type { Task } from "@theplanner/core";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeState, makeTask, NOW, renderWithProviders, TODAY } from "../test/utils";
import { TodayPage } from "./Today";

const { api } = vi.hoisted(() => ({ api: {} as Record<string, ReturnType<typeof vi.fn>> }));
vi.mock("../lib/api", async importOriginal => ({ ...(await importOriginal<typeof import("../lib/api")>()), api }));

const tasks = [
  makeTask({ id: "a", title: "Write report", estimate: 2, due: "2026-03-10", projectId: "p1" }),
  makeTask({ id: "b", title: "Read paper", estimate: 1, due: "2026-03-12" }),
];

function mockState(state = makeState({ tasks })) {
  api.state.mockImplementation(async () => state);
}

const rowFor = async (title: string) =>
  within(await screen.findByRole("region", { name: "Today's schedule" })).getByText(title).closest("article")!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  Object.assign(api, {
    state: vi.fn(),
    // Behaves like the server: the next state fetch reflects the logged time.
    setLog: vi.fn().mockImplementation(async (id: string, date: string, hours: number) => {
      const current = await api.state.getMockImplementation()!();
      api.state.mockResolvedValue({ ...current, tasks: current.tasks.map((t: Task) => (t.id === id ? { ...t, log: { ...t.log, [date]: hours } } : t)) });
    }),
    updateTask: vi.fn().mockResolvedValue({}),
    updateSettings: vi.fn().mockResolvedValue({}),
    loadDemo: vi.fn().mockResolvedValue({}),
  });
});
afterEach(() => vi.useRealTimers());

describe("TodayPage", () => {
  it("shows the first-run empty state and loads the example semester", async () => {
    mockState(makeState());
    renderWithProviders(<TodayPage />);
    expect(await screen.findByText("Your plan starts with a task")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Load an example semester" }));
    await waitFor(() => expect(api.loadDemo).toHaveBeenCalled());
  });

  it("opens the task editor from the empty state", async () => {
    mockState(makeState());
    renderWithProviders(<TodayPage />);
    await userEvent.setup().click(await screen.findByRole("button", { name: /Add a task/ }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "New task" })).toBeInTheDocument();
  });

  it("lists today's scheduled tasks with project, due date and times", async () => {
    mockState();
    renderWithProviders(<TodayPage />);
    const schedule = await screen.findByRole("region", { name: "Today's schedule" });
    const rows = within(schedule).getAllByRole("article");
    expect(rows).toHaveLength(2);
    expect(within(schedule).getByText("Write report")).toBeInTheDocument();
    expect(within(schedule).getByText("Read paper")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Cyber")).toBeInTheDocument();
    expect(within(rows[0]).getByText("09:00")).toBeInTheDocument();
    expect(screen.getByText(/to go/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Today's hours" })).toBeInTheDocument();
  });

  it("logs the planned time when a task is ticked off", async () => {
    mockState();
    renderWithProviders(<TodayPage />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Done for today: Write report" }));
    await waitFor(() => expect(api.setLog).toHaveBeenCalledTimes(1));
    const [id, date, hours] = api.setLog.mock.calls[0];
    expect([id, date]).toEqual(["a", TODAY]);
    // Nothing logged yet, so the whole planned block (the 2h estimate, fully scheduled today) is logged.
    expect(hours).toBe(2);
  });

  it("shows the total of finished work in the Done today header", async () => {
    mockState();
    renderWithProviders(<TodayPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Done for today: Read paper" }));
    const done = await screen.findByRole("region", { name: "Done today" });
    expect(within(done).getByRole("heading", { name: "Done today" }).nextElementSibling).toHaveTextContent(/^1h$/);
  });

  describe("focus timer", () => {
    async function openFocus() {
      mockState();
      renderWithProviders(<TodayPage />);
      const row = await rowFor("Write report");
      // Real timers until the page has loaded; then fake the interval so the clock can be advanced.
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
      vi.setSystemTime(NOW);
      fireEvent.click(within(row).getByRole("button", { name: "Focus" }));
      return screen.getByRole("dialog", { name: "Focus on Write report" });
    }

    it("counts down and logs the elapsed time on stop", async () => {
      const dialog = await openFocus();
      expect(within(dialog).getByText("120:00")).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(30 * 60 * 1000); });
      expect(within(dialog).getByText("90:00")).toBeInTheDocument();
      await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: /Stop and log/ })); });
      expect(api.setLog).toHaveBeenCalledTimes(1);
      expect(api.setLog).toHaveBeenCalledWith("a", TODAY, 0.5);
      expect(screen.queryByRole("dialog", { name: "Focus on Write report" })).not.toBeInTheDocument();
    });

    it("pauses the clock and logs nothing when closed without logging", async () => {
      const dialog = await openFocus();
      act(() => { vi.advanceTimersByTime(10 * 60 * 1000); });
      fireEvent.click(within(dialog).getByRole("button", { name: /Pause/ }));
      act(() => { vi.advanceTimersByTime(10 * 60 * 1000); });
      expect(within(dialog).getByText("110:00")).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole("button", { name: "Close without logging" }));
      expect(screen.queryByRole("dialog", { name: "Focus on Write report" })).not.toBeInTheDocument();
      expect(api.setLog).not.toHaveBeenCalled();
    });
  });

  it("moves a ticked task into Done today after the state refreshes", async () => {
    mockState();
    renderWithProviders(<TodayPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Done for today: Read paper" }));
    const done = await screen.findByRole("region", { name: "Done today" });
    expect(within(done).getByRole("button", { name: "Mark not done: Read paper" })).toBeInTheDocument();
  });

  it("adds 30 minutes to today's log", async () => {
    mockState();
    renderWithProviders(<TodayPage />);
    const row = await rowFor("Write report");
    await userEvent.setup().click(within(row).getByRole("button", { name: "+30 min" }));
    await waitFor(() => expect(api.setLog).toHaveBeenCalledWith("a", TODAY, 0.5));
  });

  it("marks a task finished", async () => {
    mockState();
    renderWithProviders(<TodayPage />);
    const row = await rowFor("Write report");
    await userEvent.setup().click(within(row).getByRole("button", { name: "Finish task" }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledWith("a", { status: "done" }));
    expect(await screen.findByText("Task finished")).toBeInTheDocument();
  });

  it("explains a day with no hours and lets you add some", async () => {
    const base = makeState({ tasks });
    mockState({ ...base, user: { ...base.user, settings: { ...base.user.settings, weekdayHours: [0, 0, 0, 0, 0, 0, 0] } } });
    renderWithProviders(<TodayPage />);
    expect(await screen.findByText("No hours today")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "More: hours today" }));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ overrides: { [TODAY]: 0.5 } }));
  });

  it("warns about deadlines that cannot be met", async () => {
    mockState(makeState({ tasks: [makeTask({ id: "x", title: "Huge thesis", estimate: 100, due: "2026-03-06" })] }));
    renderWithProviders(<TodayPage />);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/Huge thesis/)).toBeInTheDocument();
  });
});
