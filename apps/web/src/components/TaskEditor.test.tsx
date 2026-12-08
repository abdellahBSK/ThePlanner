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

  it("clamps a typed estimate below 15 minutes up to 0.25", async () => {
    await openEditor("t1");
    const est = screen.getByLabelText("Estimate (hours)");
    fireEvent.change(est, { target: { value: "0.1" } });
    expect(est).toHaveValue(0.25);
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
