import type { Dashboard, FleetStatus } from "@/api";
import { branchLabel } from "@/components/site/branch-labels";
import { BAND_TEXT, STATUS_TEXT } from "./ExecCharts";
import { CLASS_NAME } from "@/components/home/classes";
import { formatCount, formatHours, formatPct } from "./exec-format";

// The chart data as real tables, open by default: nothing is shown only in a chart.
export function ExecTables({
  dashboard,
  fleet,
}: {
  dashboard: Dashboard;
  fleet: FleetStatus;
}) {
  return (
    <>
      <details className="desk-section exec-details" open>
        <summary>Utilisation data table</summary>
        <div
          className="desk-table-wrap"
          tabIndex={0}
          role="region"
          aria-label="Utilisation data table"
        >
          <table className="desk-table">
            <caption>
              Utilisation by branch and class, target{" "}
              {formatPct(dashboard.target_band_pct[0])} to{" "}
              {formatPct(dashboard.target_band_pct[1])}
            </caption>
            <thead>
              <tr>
                <th scope="col">Branch</th>
                <th scope="col">Class</th>
                <th scope="col">Vehicles</th>
                <th scope="col">Rented hours</th>
                <th scope="col">Available hours</th>
                <th scope="col">Utilisation</th>
                <th scope="col">Against target</th>
              </tr>
            </thead>
            <tbody>
              {dashboard.utilisation.map((r) => (
                <tr key={`${r.branch}-${r.vehicle_class}`}>
                  <th scope="row">{branchLabel(r.branch)}</th>
                  <td>{CLASS_NAME[r.vehicle_class]}</td>
                  <td>{formatCount(r.vehicles)}</td>
                  <td>{formatHours(r.rented_hours)}</td>
                  <td>{formatHours(r.available_hours)}</td>
                  <td>
                    {r.utilisation_pct === null
                      ? "No data"
                      : formatPct(r.utilisation_pct)}
                  </td>
                  <td>{BAND_TEXT[r.band]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <details className="desk-section exec-details" open>
        <summary>Fleet status data table</summary>
        <div
          className="desk-table-wrap"
          tabIndex={0}
          role="region"
          aria-label="Fleet status data table"
        >
          <table className="desk-table">
            <caption>Vehicles by branch, class and status</caption>
            <thead>
              <tr>
                <th scope="col">Branch</th>
                <th scope="col">Class</th>
                <th scope="col">Status</th>
                <th scope="col">Vehicles</th>
              </tr>
            </thead>
            <tbody>
              {fleet.items.map((i) => (
                <tr key={`${i.branch}-${i.vehicle_class}-${i.status}`}>
                  <th scope="row">{branchLabel(i.branch)}</th>
                  <td>{CLASS_NAME[i.vehicle_class]}</td>
                  <td>{STATUS_TEXT[i.status]}</td>
                  <td>{formatCount(i.count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
