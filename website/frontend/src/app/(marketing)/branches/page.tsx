import type { Metadata } from "next";
import { BranchList } from "@/components/branches/BranchList";
import "@/components/branches/branches.css";

export const metadata: Metadata = {
  title: "Branches",
  description:
    "Three YB Rental branches in Metro Manila: PUPQC Campus Hub, Makati Business District and NAIA Terminal 3 Office, with address, hours, phone and map.",
};

export default function BranchesPage() {
  return (
    <>
      <header className="branches-head">
        <h1>Three branches in Metro Manila</h1>
        <p>
          Pick up and return at any of our three branches. A return to another
          branch adds a drop-off fee, shown in your quote.
        </p>
      </header>
      <BranchList />
    </>
  );
}
