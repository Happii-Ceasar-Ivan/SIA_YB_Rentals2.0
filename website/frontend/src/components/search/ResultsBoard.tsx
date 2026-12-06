"use client";

import Link from "next/link";
import type { AvailabilityResponse, VehicleClass } from "@/api";
import { CLASS_NAME } from "@/components/home/classes";
import { useLit } from "@/components/policy/useLit";
import { Car } from "@/components/site/Car";
import { branchLabel } from "@/components/site/branch-labels";
import { formatPeso } from "@/components/site/format";
import { LitNumeral } from "@/components/site/LitNumeral";
import { carHref, type SearchQuery } from "./search-query";

type Row = AvailabilityResponse["vehicles"][number];

function Head() {
  return (
    <thead>
      <tr>
        <th scope="col">Plate</th>
        <th scope="col">Class</th>
        <th scope="col" className="bk-col-branch">
          Branch
        </th>
        <th scope="col" className="bk-col-status">
          Status
        </th>
        <th scope="col" className="bk-col-rate">
          Daily rate (PHP)
        </th>
        <th scope="col">
          <span className="bs-hidden">Action</span>
        </th>
      </tr>
    </thead>
  );
}

function BoardRow({ v, q }: { v: Row; q: SearchQuery }) {
  const lit = useLit(true);
  const cls = v.vehicle_class as VehicleClass;
  return (
    <tr>
      <th scope="row">
        <span className="bk-plate">{v.plate}</span>
      </th>
      <td>
        <span className="bk-class">
          <Car vehicleClass={cls} className="bk-car" />
          <span>{CLASS_NAME[cls]}</span>
        </span>
      </td>
      <td className="bk-col-branch">{branchLabel(v.branch)}</td>
      <td className="bk-col-status">
        <span className="bk-status">Free</span>
      </td>
      <td className="bk-col-rate">
        {/* The server's daily_rate, formatted and never computed. */}
        <LitNumeral text={formatPeso(v.daily_rate)} lit={lit} size="board" />
      </td>
      <td className="bk-col-act">
        <Link
          href={carHref(v.id, q)}
          className="bk-reserve"
          aria-label={`Reserve ${v.plate}, ${CLASS_NAME[cls]}`}
        >
          Reserve
        </Link>
      </td>
    </tr>
  );
}

export function ResultsBoard({
  data,
  query,
}: {
  data: AvailabilityResponse;
  query: SearchQuery;
}) {
  return (
    <div className="bk-board on-dark">
      <table>
        <caption className="bs-hidden">Free cars for your dates</caption>
        <Head />
        <tbody>
          {data.vehicles.map((v) => (
            <BoardRow key={v.id} v={v} q={query} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Row frames while the server answers: unlit dashes in the same glyph slots,
// Seam bars for the rest. Not a spinner over the page.
export function BoardSkeleton() {
  return (
    <div className="bk-board on-dark" aria-hidden="true">
      <table>
        <Head />
        <tbody>
          {[0, 1, 2].map((i) => (
            <tr key={i}>
              <th scope="row">
                <span className="bk-bar bk-bar-plate" />
              </th>
              <td>
                <span className="bk-bar bk-bar-class" />
              </td>
              <td className="bk-col-branch">
                <span className="bk-bar bk-bar-branch" />
              </td>
              <td className="bk-col-status">
                <span className="bk-bar bk-bar-status" />
              </td>
              <td className="bk-col-rate">
                <LitNumeral text="–,–––" lit={false} size="board" />
              </td>
              <td className="bk-col-act">
                <span className="bk-bar bk-bar-act" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
