import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeState, NOW, renderWithProviders } from "../test/utils";

const { api } = vi.hoisted(() => ({ api: {} as Record<string, ReturnType<typeof vi.fn>> }));
vi.mock("../lib/api", async importOriginal => ({ ...(await importOriginal<typeof import("../lib/api")>()), api }));
import { QuickAdd } from "./QuickAdd";

async function setup() {
  renderWithProviders(<QuickAdd />);
  const input = (await screen.findByLabelText("Add a task")) as HTMLInputElement;
  return { input, user: userEvent.setup() };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  Object.assign(api, { state: vi.fn().mockResolvedValue(makeState()), createTask: vi.fn().mockResolvedValue({ id: "new" }) });
});
afterEach(() => vi.useRealTimers());

describe("QuickAdd", () => {
  it("parses the line and creates the task with those fields", async () => {
    const { input, user } = await setup();
    await user.type(input, "Lab report 3h due fri #Cyber !high");
    await user.click(screen.getByRole("button", { name: /add/i }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(1));
    expect(api.createTask).toHaveBeenCalledWith({ title: "Lab report", estimate: 3, due: "2026-03-06", priority: 3, projectName: "Cyber" });
  });

  it("clears the input after a successful add and confirms with a toast", async () => {
    const { input, user } = await setup();
    await user.type(input, "Read chapter 4{Enter}");
    await waitFor(() => expect(input).toHaveValue(""));
    expect(await screen.findByText("Added “Read chapter 4”")).toBeInTheDocument();
  });

  it("applies defaults (1h, normal priority, no project) for a plain title", async () => {
    const { input, user } = await setup();
    await user.type(input, "Buy notebook{Enter}");
    await waitFor(() => expect(api.createTask).toHaveBeenCalled());
    expect(api.createTask).toHaveBeenCalledWith({ title: "Buy notebook", estimate: 1, due: null, priority: 2 });
  });

  it("does nothing for empty or whitespace-only input", async () => {
    const { input, user } = await setup();
    const add = screen.getByRole("button", { name: /add/i });
    expect(add).toBeDisabled();
    await user.type(input, "   {Enter}");
    expect(api.createTask).not.toHaveBeenCalled();
    expect(screen.queryByText("Needs a title")).not.toBeInTheDocument();
  });

  it("shows a live preview of the parsed fields", async () => {
    const { input, user } = await setup();
    await user.type(input, "Essay 90m !low");
    expect(screen.getByText("Essay")).toBeInTheDocument();
    expect(screen.getByText("1h 30m")).toBeInTheDocument();
    expect(screen.getByText("low priority")).toBeInTheDocument();
  });

  it("keeps the text and shows an error when saving fails", async () => {
    api.createTask.mockRejectedValue(new Error("boom"));
    const { input, user } = await setup();
    await user.type(input, "Flaky task{Enter}");
    expect(await screen.findByText("Couldn't save. Try again.")).toBeInTheDocument();
    expect(input).toHaveValue("Flaky task");
  });

  it("focuses the input when / is pressed outside a field", async () => {
    const { input, user } = await setup();
    expect(input).not.toHaveFocus();
    await user.keyboard("/");
    expect(input).toHaveFocus();
    expect(input).toHaveValue("");
  });

  it("does not steal / typed into another input or textarea", async () => {
    const { input, user } = await setup();
    const other = document.createElement("input");
    const area = document.createElement("textarea");
    document.body.append(other, area);
    try {
      for (const el of [other, area]) {
        el.focus();
        await user.keyboard("/");
        expect(el).toHaveFocus();
        expect(el).toHaveValue("/");
        expect(input).not.toHaveFocus();
        expect(input).toHaveValue("");
      }
    } finally {
      other.remove();
      area.remove();
    }
  });
});
