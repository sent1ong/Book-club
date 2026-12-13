"use client";
import React, { useEffect, useMemo, useState } from "react";
import {
  peekShelf,
  readShelf,
  forgetShelf,
  type Shelf,
  type ShelfPick,
} from "./client";
import { PetPopup } from "../pets/PetDiary";

export type ShelfPickWithYear = ShelfPick & { operating_year: number };

export function useShelfPicks(group: string) {
  const [snapshots, setSnapshots] = useState<Shelf[]>(() => {
    const initial = peekShelf(group);
    return initial ? [initial] : [];
  });

  useEffect(() => {
    let cancelled = false;

    const syncAllYears = () => {
      const current = peekShelf(group);
      if (!current || current.group_name !== group) {
        setSnapshots([]);
        return;
      }

      const years = Array.from(
        new Set([current.operating_year, ...(current.available_years ?? [])]),
      ).filter((y): y is number => typeof y === "number" && Number.isFinite(y));

      const collected: Shelf[] = [current];
      const missingYears: number[] = [];

      for (const y of years) {
        if (y === current.operating_year) continue;
        const cached = peekShelf(group, y);
        if (cached && cached.group_name === group) {
          collected.push(cached);
        } else {
          missingYears.push(y);
        }
      }

      setSnapshots(collected);

      if (missingYears.length > 0) {
        void Promise.allSettled(
          missingYears.map((y) => readShelf(group, undefined, undefined, y)),
        ).then((results) => {
          if (cancelled) return;
          const next: Shelf[] = [current];
          for (const y of years) {
            if (y === current.operating_year) continue;
            const cached = peekShelf(group, y);
            if (cached && cached.group_name === group) {
              next.push(cached);
            }
          }
          if (results.some((r) => r.status === "fulfilled")) {
            setSnapshots(next);
          }
        });
      }
    };

    syncAllYears();
    window.addEventListener("bc98:shelf-updated", syncAllYears);

    const clear = (event: Event) => {
      if ((event as CustomEvent).detail === group) {
        forgetShelf(group);
        setSnapshots([]);
      }
    };
    window.addEventListener("bc98:pet-access-denied", clear);

    return () => {
      cancelled = true;
      window.removeEventListener("bc98:shelf-updated", syncAllYears);
      window.removeEventListener("bc98:pet-access-denied", clear);
    };
  }, [group]);

  return useMemo(() => {
    const map = new Map<string, ShelfPickWithYear[]>();
    const seen = new Set<string>();

    for (const snap of snapshots) {
      if (snap.group_name !== group) continue;
      const year = snap.operating_year ?? new Date().getFullYear();

      for (const pick of snap.picks) {
        const dedupeKey = `${year}:${pick.book_id}:${pick.user_name}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const rows = map.get(String(pick.book_id)) || [];
        rows.push({ ...pick, operating_year: year });
        map.set(String(pick.book_id), rows);
      }
    }

    return map;
  }, [snapshots, group]);
}

export const ShelfBadge = React.memo(function ShelfBadge({
  picks,
}: {
  picks?: (ShelfPick | ShelfPickWithYear)[];
}) {
  const [openYear, setOpenYear] = useState<number | null>(null);
  if (!picks?.length) return null;

  const fallbackYear = new Date().getFullYear();

  // 연도별로 picks 그룹핑
  const byYear = new Map<number, (ShelfPick | ShelfPickWithYear)[]>();
  for (const pick of picks) {
    const y =
      "operating_year" in pick && typeof pick.operating_year === "number"
        ? pick.operating_year
        : fallbackYear;
    const list = byYear.get(y) || [];
    list.push(pick);
    byYear.set(y, list);
  }

  const sortedYears = Array.from(byYear.keys()).sort((a, b) => a - b);
  const activePicks = openYear !== null ? byYear.get(openYear) || [] : [];

  return (
    <>
      {sortedYears.map((year) => {
        const yearPicks = byYear.get(year)!;
        const names = yearPicks.map((p) => p.user_name).filter(Boolean);
        const label =
          yearPicks.length === 1
            ? `🏆 ${year} ${names[0]}의 픽`
            : `🏆 ${year} ${names.join(" · ")}의 픽`;

        return (
          <button
            key={year}
            type="button"
            className="bg-amber-100 text-amber-900 border border-amber-300 text-xs px-1 whitespace-nowrap"
            onClick={() => setOpenYear(year)}
          >
            {label}
          </button>
        );
      })}

      {openYear !== null && activePicks.length > 0 && (
        <PetPopup
          title={
            activePicks.length === 1
              ? `🏆 ${openYear} ${activePicks[0].user_name}의 픽`
              : `🏆 ${openYear} ${activePicks.map((p) => p.user_name).join(" · ")}의 픽`
          }
          close={() => setOpenYear(null)}
        >
          {activePicks.map((pick) => (
            <div key={`${openYear}-${pick.user_name}`} className="mb-3 break-words">
              <b>
                {openYear} {pick.user_name}의 픽 · {pick.title}
              </b>
              <p className="whitespace-pre-wrap mt-1">{pick.reason}</p>
            </div>
          ))}
        </PetPopup>
      )}
    </>
  );
});
