import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import BranchesPage, { metadata } from "./page";

const NAMES = [
  "PUPQC Campus Hub",
  "Makati Business District",
  "NAIA Terminal 3 Office",
];

describe("/branches", () => {
  it("lists the three branches with phone, hours and maps", async () => {
    render(<BranchesPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: /three branches/i }),
    ).toBeInTheDocument();

    for (const name of NAMES) {
      expect(
        await screen.findByRole("heading", { level: 2, name }),
      ).toBeInTheDocument();
      // The map loads only on request (no OSM request before the click).
      expect(screen.queryByTitle(`Map of ${name}`)).not.toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", { name: `Show map of ${name}` }),
      );
      const frame = screen.getByTitle(`Map of ${name}`);
      expect(frame.tagName).toBe("IFRAME");
      expect(frame.getAttribute("src")).toMatch(
        /^https:\/\/www\.openstreetmap\.org\/export\/embed\.html\?bbox=.+&layer=mapnik&marker=/,
      );
    }
    // API names appear as small sub-labels
    expect(screen.getByText("Quezon City")).toBeInTheDocument();

    const tel = screen.getAllByRole("link", { name: /\+63/ });
    expect(tel).toHaveLength(3);
    expect(tel[0]).toHaveAttribute("href", "tel:+63255550101");
    expect(screen.getByText("Daily 5:00 to 23:00")).toBeInTheDocument();
  });

  it("links to OpenStreetMap in a new tab and credits it", async () => {
    render(<BranchesPage />);
    await screen.findByRole("heading", { level: 2, name: NAMES[0] });
    const open = screen.getAllByRole("link", {
      name: /Open map in OpenStreetMap/,
    });
    expect(open).toHaveLength(3);
    for (const a of open) {
      expect(a.getAttribute("href")).toMatch(
        /^https:\/\/www\.openstreetmap\.org\/\?mlat=.+&mlon=.+#map=17\//,
      );
      expect(a).toHaveAttribute("target", "_blank");
      expect(a).toHaveAttribute("rel", "noopener noreferrer");
      expect(a).toHaveTextContent(/new tab/);
    }
    const credit = screen.getAllByRole("link", {
      name: /OpenStreetMap contributors \(opens in a new tab\)/,
    });
    expect(credit).toHaveLength(3);
    expect(credit[0]).toHaveAttribute(
      "href",
      "https://www.openstreetmap.org/copyright",
    );
    expect(credit[0]).toHaveAttribute("target", "_blank");
    expect(credit[0]).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("has a title and description", () => {
    expect(metadata.title).toBe("Branches");
    expect(metadata.description).toBeTruthy();
  });
});
