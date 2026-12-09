import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiProblem, type StaffUser } from "@/api";
import { UsersScreen } from "./UsersScreen";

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

const carla: StaffUser = {
  id: "u-staff-1",
  email: "carla@example.test",
  name: "Carla Santos",
  role: "branch_staff",
  branch: "MKT",
  disabled: false,
  mfa_enabled: true,
  created_at: "2026-11-01T09:00:00+08:00",
  last_login_at: null,
};
const felix: StaffUser = {
  ...carla,
  id: "u-it-1",
  email: "felix@example.test",
  name: "Felix Ong",
  role: "it_admin",
  branch: null,
};

function problem(status: number, detail?: string) {
  return new ApiProblem({
    type: "about:blank",
    title: `HTTP ${status}`,
    status,
    detail,
  });
}

let list: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  list = vi
    .spyOn(api, "listStaffUsers")
    .mockResolvedValue({ items: [carla, felix], total: 2 });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("UsersScreen", () => {
  it("lists staff accounts with a caption and a row header", async () => {
    render(<UsersScreen />);
    expect(
      await screen.findByRole("rowheader", { name: "Carla Santos" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("table")).toHaveAccessibleName(
      /^Staff accounts, showing 1.2 of 2$/,
    );
    expect(screen.getAllByRole("columnheader").length).toBeGreaterThan(5);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({ limit: 50, offset: 0 });
  });

  it("fetches only when Apply is pressed and keeps the URL clean", async () => {
    const user = userEvent.setup();
    render(<UsersScreen />);
    await screen.findByRole("rowheader", { name: "Carla Santos" });
    await user.type(screen.getByLabelText("Name or email"), "carla");
    expect(list).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(list).toHaveBeenLastCalledWith({ q: "carla", limit: 50, offset: 0 });
    expect(window.location.search).toBe("");
  });

  it("disables Next when everything is shown and pages with the server total", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<UsersScreen />);
    await screen.findByRole("rowheader", { name: "Carla Santos" });
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    unmount();
    list.mockResolvedValue({ items: [carla, felix], total: 120 });
    render(<UsersScreen />);
    const next = await screen.findByRole("button", { name: "Next" });
    await waitFor(() => expect(next).toBeEnabled());
    await user.click(next);
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({ limit: 50, offset: 50 }),
    );
  });

  describe("create", () => {
    async function openCreate() {
      const user = userEvent.setup();
      render(<UsersScreen />);
      await screen.findByRole("rowheader", { name: "Carla Santos" });
      await user.click(
        screen.getByRole("button", { name: "Add staff account" }),
      );
      return user;
    }

    it("checks the form before asking for a confirm", async () => {
      const create = vi.spyOn(api, "createStaffUser");
      const user = await openCreate();
      await user.click(screen.getByRole("button", { name: "Create account" }));
      expect(screen.getByText("Enter an email address.")).toBeInTheDocument();
      expect(screen.getByText("Enter a name.")).toBeInTheDocument();
      expect(screen.getByText("Choose a role.")).toBeInTheDocument();
      expect(create).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("shows Branch only for branch staff and requires it", async () => {
      const user = await openCreate();
      const form = screen.getByRole("form", { name: "Add staff account" });
      await user.selectOptions(
        within(form).getByLabelText("Role"),
        "fleet_admin",
      );
      expect(within(form).queryByLabelText("Branch")).toBeNull();
      await user.selectOptions(
        within(form).getByLabelText("Role"),
        "branch_staff",
      );
      await user.type(within(form).getByLabelText("Email"), "a@example.test");
      await user.type(within(form).getByLabelText("Name"), "A B");
      await user.click(
        within(form).getByRole("button", { name: "Create account" }),
      );
      expect(
        screen.getByText("Choose a branch for branch staff."),
      ).toBeInTheDocument();
    });

    it("confirms, creates, shows the server's answer and reloads", async () => {
      const create = vi.spyOn(api, "createStaffUser").mockResolvedValue({
        id: "u-new",
        email: "new.desk@example.test",
        name: "New Desk",
        role: "branch_staff",
        branch: "QC",
        disabled: false,
        mfa_enabled: false,
        setup_link_sent: true,
      });
      const user = await openCreate();
      const form = screen.getByRole("form", { name: "Add staff account" });
      await user.type(
        within(form).getByLabelText("Email"),
        " new.desk@example.test ",
      );
      await user.type(within(form).getByLabelText("Name"), "New Desk");
      await user.selectOptions(
        within(form).getByLabelText("Role"),
        "branch_staff",
      );
      await user.selectOptions(within(form).getByLabelText("Branch"), "QC");
      await user.click(
        within(form).getByRole("button", { name: "Create account" }),
      );
      const dialog = screen.getByRole("dialog", {
        name: "Create an account for New Desk?",
      });
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(create).not.toHaveBeenCalled();
      await user.click(
        within(form).getByRole("button", { name: "Create account" }),
      );
      await user.click(
        within(
          screen.getByRole("dialog", {
            name: "Create an account for New Desk?",
          }),
        ).getByRole("button", { name: "Create account" }),
      );
      expect(create).toHaveBeenCalledWith({
        email: "new.desk@example.test",
        name: "New Desk",
        role: "branch_staff",
        branch: "QC",
      });
      expect(
        await screen.findByText(/Account created for New Desk\./),
      ).toBeInTheDocument();
      await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(1));
    });

    it("shows a 409 and keeps the typed values", async () => {
      vi.spyOn(api, "createStaffUser").mockRejectedValue(
        problem(409, "Email already registered"),
      );
      const user = await openCreate();
      const form = screen.getByRole("form", { name: "Add staff account" });
      await user.type(within(form).getByLabelText("Email"), "dup@example.test");
      await user.type(within(form).getByLabelText("Name"), "Dup");
      await user.selectOptions(within(form).getByLabelText("Role"), "it_admin");
      await user.click(
        within(form).getByRole("button", { name: "Create account" }),
      );
      await user.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Create account",
        }),
      );
      expect(
        await screen.findByText("Email already registered"),
      ).toBeInTheDocument();
      expect(within(form).getByLabelText("Email")).toHaveValue(
        "dup@example.test",
      );
    });

    it("never offers owner admin", async () => {
      await openCreate();
      const form = screen.getByRole("form", { name: "Add staff account" });
      expect(
        within(form).queryByRole("option", { name: "Owner admin" }),
      ).toBeNull();
    });
  });

  describe("selected account", () => {
    async function manage(name = "Carla Santos") {
      const user = userEvent.setup();
      render(<UsersScreen />);
      await screen.findByRole("rowheader", { name });
      await user.click(screen.getByRole("button", { name: `Manage ${name}` }));
      return user;
    }

    it("disables an account after a confirm and shows the saved line", async () => {
      const update = vi
        .spyOn(api, "updateStaffUser")
        .mockResolvedValue({ ...carla, disabled: true });
      const user = await manage();
      await user.click(screen.getByRole("button", { name: "Disable account" }));
      await user.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Disable account",
        }),
      );
      expect(update).toHaveBeenCalledWith("u-staff-1", { disabled: true });
      expect(
        await screen.findByText(
          "Saved. Carla Santos: Branch staff, MKT, disabled.",
        ),
      ).toBeInTheDocument();
    });

    it("shows the server's 409 for your own account (the screen does not decide)", async () => {
      vi.spyOn(api, "updateStaffUser").mockRejectedValue(
        problem(409, "You cannot disable or demote yourself"),
      );
      const user = await manage("Felix Ong");
      await user.click(screen.getByRole("button", { name: "Disable account" }));
      await user.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Disable account",
        }),
      );
      expect(
        await screen.findByText("You cannot disable or demote yourself"),
      ).toBeInTheDocument();
    });

    it("changes access with only the role when it is not branch staff", async () => {
      const update = vi
        .spyOn(api, "updateStaffUser")
        .mockResolvedValue({ ...carla, role: "it_admin", branch: null });
      const user = await manage();
      await user.selectOptions(
        within(
          screen.getByRole("region", { name: "Carla Santos" }),
        ).getByLabelText("Role"),
        "it_admin",
      );
      await user.click(screen.getByRole("button", { name: "Save access" }));
      await user.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Change access",
        }),
      );
      expect(update).toHaveBeenCalledWith("u-staff-1", { role: "it_admin" });
    });

    it("says nothing to change without a request", async () => {
      const update = vi.spyOn(api, "updateStaffUser");
      const user = await manage();
      await user.click(screen.getByRole("button", { name: "Save access" }));
      expect(screen.getByText("Nothing to change.")).toBeInTheDocument();
      expect(update).not.toHaveBeenCalled();
    });

    it("resets the authenticator after a confirm", async () => {
      const reset = vi
        .spyOn(api, "resetStaffTotp")
        .mockResolvedValue({ setup_link_sent: true });
      const user = await manage();
      await user.click(
        screen.getByRole("button", { name: "Reset authenticator" }),
      );
      await user.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Reset authenticator",
        }),
      );
      expect(reset).toHaveBeenCalledWith("u-staff-1");
      expect(
        await screen.findByText(/Done\. A setup link was sent/),
      ).toBeInTheDocument();
    });
  });

  it("replaces the list with the lockout panel on a 403", async () => {
    list.mockRejectedValue(problem(403));
    render(<UsersScreen />);
    expect(
      await screen.findByText(
        "This account can no longer use the IT admin tools.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Go to staff home" }),
    ).toHaveAttribute("href", "/staff");
    expect(document.body.textContent).not.toContain("example.test");
  });

  it("never logs or stores anything while creating, searching and disabling", async () => {
    const spies = (["log", "info", "warn", "error"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    vi.spyOn(api, "createStaffUser").mockResolvedValue({
      id: "u-new",
      email: "n@example.test",
      name: "N",
      role: "it_admin",
      branch: null,
      disabled: false,
      mfa_enabled: false,
      setup_link_sent: true,
    });
    vi.spyOn(api, "updateStaffUser").mockResolvedValue({
      ...carla,
      disabled: true,
    });
    const user = userEvent.setup();
    render(<UsersScreen />);
    await screen.findByRole("rowheader", { name: "Carla Santos" });
    await user.click(screen.getByRole("button", { name: "Add staff account" }));
    const form = screen.getByRole("form", { name: "Add staff account" });
    await user.type(within(form).getByLabelText("Email"), "n@example.test");
    await user.type(within(form).getByLabelText("Name"), "N");
    await user.selectOptions(within(form).getByLabelText("Role"), "it_admin");
    await user.click(
      within(form).getByRole("button", { name: "Create account" }),
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Create account",
      }),
    );
    await screen.findByText(/Account created/);
    await user.type(screen.getByLabelText("Name or email"), "carla");
    await user.click(screen.getByRole("button", { name: "Apply filters" }));
    await user.click(
      screen.getByRole("button", { name: "Manage Carla Santos" }),
    );
    await user.click(screen.getByRole("button", { name: "Disable account" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Disable account",
      }),
    );
    await screen.findByText(/disabled\./);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });
});
