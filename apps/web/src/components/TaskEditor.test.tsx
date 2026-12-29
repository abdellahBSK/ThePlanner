import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeState, makeTask, NOW, renderWithProviders } from "../test/utils";
import { useTaskEditor } from "./TaskEditor";

const { api } = vi.hoisted(() => ({ api: {} as Record<string, ReturnType<typeof vi.fn>> }));
vi.mock("../lib/api", async importOriginal => ({ ...(await importOriginal<typeof import("../lib/api")>()), api }));

function Opener({ id }: { id: string | null }) {
  const open = useTaskEditor();
  return <button onClick={() => open(id)}>open editor</button>;
}

const task = makeTask({ id: "t1", title: "Write report", projectId: "p1", estimate: 2, due: "2026-03-10", dueConfirmed: false, priority: 3, notes: "outline first", log: { "2026-03-03": 1 } });

async function openEditor(id: string | null) {
  renderWithProviders(<Opener id={id} />);
  const user = userEvent.setup();
  await user.click(await screen.findByText("open editor"));
  await screen.findByRole("dialog");
  return user;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  Object.assign(api, {
    state: vi.fn().mockResolvedValue(makeState({ tasks: [task] })),
    updateTask: vi.fn().mockResolvedValue(task),
    createTask: vi.fn().mockResolvedValue(task),
    deleteTask: vi.fn().mockResolvedValue(undefined),
  });
});
afterEach(() => vi.useRealTimers());

describe("TaskEditor", () => {
  it("fills the fields from an existing task", async () => {
    await openEditor("t1");
    expect(screen.getByRole("heading", { name: "Edit task" })).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).toHaveValue("Write report");
    expect(screen.getByLabelText("Project")).toHaveValue("p1");
    expect(screen.getByLabelText("Estimate (hours)")).toHaveValue(2);
    expect(screen.getByLabelText("Deadline")).toHaveValue("2026-03-10");
    expect(screen.getByLabelText("This deadline is a guess")).toBeChecked();
    expect(screen.getByLabelText("Notes")).toHaveValue("outline first");
    expect(screen.getByRole("button", { name: "High" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/1h logged of 2h/)).toBeInTheDocument();
  });

  it("saves only through update with the edited draft and closes", async () => {
    const user = await openEditor("t1");
    const title = screen.getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "  Final report  ");
    await user.click(screen.getByRole("button", { name: "Low" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    const [id, patch] = api.updateTask.mock.calls[0];
    expect(id).toBe("t1");
    expect(patch).toMatchObject({ title: "Final report", priority: 1, estimate: 2, due: "2026-03-10", projectId: "p1" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("creates a new task, including a new project name", async () => {
    const user = await openEditor(null);
    expect(screen.getByRole("heading", { name: "New task" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add task" })).toBeDisabled();
    await user.type(screen.getByLabelText("Title"), "Study");
    await user.selectOptions(screen.getByLabelText("Project"), "__new");
    await user.type(screen.getByLabelText("New project name"), "Big Data");
    await user.click(screen.getByRole("button", { name: "Add task" }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(1));
    expect(api.createTask.mock.calls[0][0]).toMatchObject({ title: "Study", projectId: null, projectName: "Big Data", estimate: 2, status: "todo" });
  });

  it("does not save a blank title", async () => {
    const user = await openEditor("t1");
    await user.clear(screen.getByLabelText("Title"));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(api.updateTask).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("clamps a typed estimate below 15 minutes up to 0.25 on blur", async () => {
    const user = await openEditor("t1");
    const est = screen.getByLabelText("Estimate (hours)");
    fireEvent.change(est, { target: { value: "0.1" } });
    expect(est).toHaveValue(0.1);
    fireEvent.blur(est);
    expect(est).toHaveValue(0.25);
  });

  it("lets the estimate be cleared and retyped without snapping", async () => {
    const user = await openEditor("t1");
    const est = screen.getByLabelText("Estimate (hours)");
    await user.clear(est);
    expect(est).toHaveValue(null);
    await user.type(est, "3");
    expect(est).toHaveValue(3);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0][1]).toMatchObject({ estimate: 3 });
  });

  it("restores the previous estimate when cleared and blurred, and on save", async () => {
    const user = await openEditor("t1");
    const est = screen.getByLabelText("Estimate (hours)");
    await user.clear(est);
    await user.tab();
    expect(est).toHaveValue(2);
    await user.clear(est);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0][1]).toMatchObject({ estimate: 2 });
  });

  it("keeps a partial decimal like '.5' while typing and only parses it on blur", async () => {
    const user = await openEditor("t1");
    const est = screen.getByLabelText("Estimate (hours)");
    await user.clear(est);
    await user.type(est, ".5");
    expect(est).toHaveValue(0.5);
    expect(api.updateTask).not.toHaveBeenCalled();
    await user.tab();
    expect(est).toHaveValue(0.5);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0][1]).toMatchObject({ estimate: 0.5 });
  });

  it("does not snap a trailing-dot partial like '1.' while typing", async () => {
    const user = await openEditor("t1");
    const est = screen.getByLabelText("Estimate (hours)");
    await user.clear(est);
    await user.type(est, "1.");
    // Mid-typing the field must not be rewritten to the last saved value (2).
    expect(est).not.toHaveValue(2);
    await user.type(est, "5");
    expect(est).toHaveValue(1.5);
    await user.tab();
    expect(est).toHaveValue(1.5);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0][1]).toMatchObject({ estimate: 1.5 });
  });

  it("clamps '0' up to the 0.25 minimum on blur and saves 0.25", async () => {
    const user = await openEditor("t1");
    const est = screen.getByLabelText("Estimate (hours)");
    await user.clear(est);
    await user.type(est, "0");
    expect(est).toHaveValue(0);
    await user.tab();
    expect(est).toHaveValue(0.25);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0][1]).toMatchObject({ estimate: 0.25 });
  });

  it("clamps an estimate above 500 down to 500 on blur", async () => {
    const user = await openEditor("t1");
    const est = screen.getByLabelText("Estimate (hours)");
    await user.clear(est);
    await user.type(est, "1000");
    expect(est).toHaveValue(1000);
    await user.tab();
    expect(est).toHaveValue(500);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0][1]).toMatchObject({ estimate: 500 });
  });

  it("blocks Enter-submit of an out-of-range estimate via native min validation, then clamps on blur", async () => {
    const user = await openEditor("t1");
    const est = screen.getByLabelText("Estimate (hours)");
    fireEvent.change(est, { target: { value: "0.1" } });
    // min=0.25 makes the input invalid, so implicit form submission does not reach save().
    expect(est).toHaveProperty("validity.rangeUnderflow", true);
    est.focus();
    await user.keyboard("{Enter}");
    expect(api.updateTask).not.toHaveBeenCalled();
    await user.tab();
    expect(est).toHaveValue(0.25);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0][1]).toMatchObject({ estimate: 0.25 });
  });

  it("keeps the existing estimate when the field is left empty and Enter submits", async () => {
    const user = await openEditor("t1");
    const est = screen.getByLabelText("Estimate (hours)");
    await user.clear(est);
    est.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0][1]).toMatchObject({ estimate: 2 });
  });

  it("re-syncs the estimate field when the editor is opened for a different task", async () => {
    const other = makeTask({ id: "t2", title: "Review slides", estimate: 7 });
    api.state.mockResolvedValue(makeState({ tasks: [task, other] }));
    // Two openers, one per task, so the editor is opened for t1 then for t2.
    const TwoOpeners = () => {
      const open = useTaskEditor();
      return (
        <>
          <button onClick={() => open("t1")}>open t1</button>
          <button onClick={() => open("t2")}>open t2</button>
        </>
      );
    };
    renderWithProviders(<TwoOpeners />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "open t1" }));
    const est = await screen.findByLabelText("Estimate (hours)");
    expect(est).toHaveValue(2);
    // Leave a dirty, uncommitted value behind, then close without blurring.
    await user.clear(est);
    await user.type(est, "9");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "open t2" }));
    await screen.findByRole("dialog");
    expect(screen.getByRole("heading", { name: "Edit task" })).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).toHaveValue("Review slides");
    expect(screen.getByLabelText("Estimate (hours)")).toHaveValue(7);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0][0]).toBe("t2");
    expect(api.updateTask.mock.calls[0][1]).toMatchObject({ estimate: 7 });
  });

  it("closes on Escape, Close and backdrop without saving", async () => {
    const user = await openEditor("t1");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getByText("open editor"));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByText("open editor"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.mouseDown(screen.getByLabelText("Title"));
    fireEvent.mouseDown(dialog);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.mouseDown(dialog.parentElement!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.updateTask).not.toHaveBeenCalled();
  });

  it("asks for confirmation before deleting", async () => {
    const user = await openEditor("t1");
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(api.deleteTask).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "Delete task" }));
    await waitFor(() => expect(api.deleteTask).toHaveBeenCalledWith("t1"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the editor open and shows an error when the save fails", async () => {
    api.updateTask.mockRejectedValue(new Error("nope"));
    const user = await openEditor("t1");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Couldn't save. Try again.")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
