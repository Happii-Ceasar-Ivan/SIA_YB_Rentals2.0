import { BRANCH_CODES, type BranchCode } from "@/api/types";

export function sessionBranch(
  value: string | null | undefined,
): BranchCode | null {
  return value && BRANCH_CODES.includes(value as BranchCode)
    ? (value as BranchCode)
    : null;
}
