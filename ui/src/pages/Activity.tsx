import { useState } from "react";
import { useData } from "../state/data";
import { useNames } from "../state/names";
import { useLines } from "../state/lines";
import { ByDay, HistoryUnavailable } from "../components/ui";

export function Activity() {
  const { account } = useData();
  const name = useNames();
  const { list, failing } = useLines();
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(50);
  const agents = account?.agents ?? [];
  const chips: [string, string][] = [["all", "All"], ["you", "You"], ...agents.map((a): [string, string] => [String(a.id), name(a.id)])];
  const shown = (list ?? []).filter((l) => filter === "all" || (filter === "you" ? l.item.signerId === 0 : l.item.signerId === Number(filter)));

  return (
    <>
      <div className="ph">
        <h1>Activity</h1>
      </div>
      <div className="chips" role="group" aria-label="Show">
        {chips.map(([k, l]) => (
          <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
            {l}
          </button>
        ))}
      </div>
      {list === null ? (
        failing ? <HistoryUnavailable /> : <div className="empty">Loading</div>
      ) : shown.length === 0 ? (
        <div className="empty">
          <b>Nothing here yet</b>
          Actions appear here as soon as they finish.
        </div>
      ) : (
        <>
          <ByDay list={shown.slice(0, limit)} name={name} />
          {shown.length > limit && (
            <div className="more">
              <button className="btn btn-q btn-s" onClick={() => setLimit(limit + 50)}>
                Show more
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
