import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiProblem } from "@/api";
import { DlqScreen } from "./DlqScreen";

vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({
    status: "authenticated",
    user: { role: "it_admin", name: "Felix Ong", branch: null },
  }),
}));
vi.mock("@/config", () => ({ useMocks: true }));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const QUEUE = "rental.booking.q.dlq";
const msg = (id: string) => ({
  message_id: id,
  queue: QUEUE,
  error: "KeyError: 'start'",
  original_routing_key: "booking.confirmed",
  retries: 3,
  body: { reservation_id: "r1", email: "[removed]" },
});

let queues: ReturnType<typeof vi.spyOn>;
let messages: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  queues = vi.spyOn(api, "dlqQueues").mockResolvedValue({
    items: [
      { queue: QUEUE, depth: 2 },
      { queue: "booking.payment.q.dlq" as never, depth: 0 },
    ],
  });
  messages = vi.spyOn(api, "dlqMessages").mockResolvedValue({
    queue: QUEUE,
    items: [msg("m1"), msg("m2")],
    next_offset: null,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function openQueue(user: ReturnType<typeof userEvent.setup>) {
  render(<DlqScreen />);
  await user.click(
    await screen.findByRole("button", { name: `View messages in ${QUEUE}` }),
  );
  await screen.findByRole("heading", { name: `Messages in ${QUEUE}` });
}

describe("DlqScreen", () => {
  it("lists the queues the server sends, including unknown names", async () => {
    render(<DlqScreen />);
    expect(
      await screen.findByText("booking.payment.q.dlq"),
    ).toBeInTheDocument();
    expect(screen.getByRole("table")).toHaveAccessibleName(
      "Dead-letter queues",
    );
  });

  it("says so when the server lists no queue", async () => {
    queues.mockResolvedValue({ items: [] });
    render(<DlqScreen />);
    expect(
      await screen.findByText("The server lists no dead-letter queues."),
    ).toBeInTheDocument();
  });

  it("shows messages with the body as the server redacted it", async () => {
    const user = userEvent.setup();
    await openQueue(user);
    expect(messages).toHaveBeenCalledWith(QUEUE, { limit: 20, offset: 0 });
    expect(screen.getAllByText(/\[removed\]/).length).toBeGreaterThan(0);
  });

  it("makes no call when the replay is cancelled", async () => {
    const replay = vi.spyOn(api, "replayDeadLetter");
    const user = userEvent.setup();
    await openQueue(user);
    await user.click(screen.getByRole("button", { name: "Replay message m1" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(replay).not.toHaveBeenCalled();
  });

  it("replays after a confirm, shows the answer and reloads the queues", async () => {
    const replay = vi.spyOn(api, "replayDeadLetter").mockResolvedValue({
      replayed: true,
      message_id: "m1",
      queue: "rental.booking.q",
    });
    const user = userEvent.setup();
    await openQueue(user);
    const before = queues.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Replay message m1" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Replay message",
      }),
    );
    expect(replay).toHaveBeenCalledWith(QUEUE, "m1");
    expect(
      await screen.findByText(
        "Replayed. Message m1 went back to rental.booking.q.",
      ),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(queues.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("shows a 404 on replay in the server's words", async () => {
    vi.spyOn(api, "replayDeadLetter").mockRejectedValue(
      new ApiProblem({
        type: "about:blank",
        title: "Not found",
        status: 404,
        detail: "Message not found in this queue",
      }),
    );
    const user = userEvent.setup();
    await openQueue(user);
    await user.click(screen.getByRole("button", { name: "Replay message m1" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Replay message",
      }),
    );
    expect(await screen.findByText("Not found.")).toBeInTheDocument();
    expect(
      screen.getByText("Message not found in this queue"),
    ).toBeInTheDocument();
  });

  it("appends the next page with next_offset", async () => {
    messages.mockResolvedValueOnce({
      queue: QUEUE,
      items: [msg("m1")],
      next_offset: 1,
    });
    messages.mockResolvedValueOnce({
      queue: QUEUE,
      items: [msg("m2")],
      next_offset: null,
    });
    const user = userEvent.setup();
    await openQueue(user);
    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(messages).toHaveBeenLastCalledWith(QUEUE, { limit: 20, offset: 1 });
    expect(
      await screen.findByRole("button", { name: "Replay message m2" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Replay message m1" }),
    ).toBeInTheDocument();
  });
});
