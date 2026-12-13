"use client";
import React, { useEffect, useMemo, useState } from "react";
import { peekShelf, forgetShelf, type Shelf, type ShelfPick } from "./client";
import { PetPopup } from "../pets/PetDiary";

export type ShelfPickWithYear = ShelfPick & { operating_year: number };

export function useShelfPicks(group: string) {
  const [snapshot, setSnapshot] = useState<Shelf | undefined>(() => peekShelf(group));
  useEffect(() => {
    const update = () => setSnapshot(peekShelf(group));
    update();
    window.addEventListener("bc98:shelf-updated", update);
    const clear = (event: Event) => {
      if ((event as CustomEvent).detail === group) {
        forgetShelf(group);
        setSnapshot(undefined);
      }
    };
    window.addEventListener("bc98:pet-access-denied", clear);
    return () => {
      window.removeEventListener("bc98:shelf-updated", update);
      window.removeEventListener("bc98:pet-access-denied", clear);
    };
  }, [group]);

  return useMemo(() => {
    const map = new Map<string, ShelfPickWithYear[]>();
    if (snapshot?.group_name === group) {
      const year = snapshot.operating_year ?? new Date().getFullYear();
      for (const pick of snapshot.picks) {
        const rows = map.get(String(pick.book_id)) || [];
        rows.push({ ...pick, operating_year: year });
        map.set(String(pick.book_id), rows);
      }
    }
    return map;
  }, [snapshot, group]);
}

export const ShelfBadge = React.memo(function ShelfBadge({
  picks,
}: {
  picks?: (ShelfPick | ShelfPickWithYear)[];
}) {
  const [open, setOpen] = useState(false);
  if (!picks?.length) return null;

  const year =
    "operating_year" in picks[0] && typeof picks[0].operating_year === "number"
      ? picks[0].operating_year
      : new Date().getFullYear();

  const names = picks.map((p) => p.user_name).filter(Boolean);
  const label =
    picks.length === 1
      ? `🏆 ${year} ${names[0]}의 픽`
      : `🏆 ${year} ${names.join(" · ")}의 픽`;

  return (
    <>
      <button
        type="button"
        className="bg-amber-100 text-amber-900 border border-amber-300 text-xs px-1 whitespace-nowrap"
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      {open && (
        <PetPopup title={label} close={() => setOpen(false)}>
          {picks.map((pick) => {
            const pickYear =
              "operating_year" in pick && typeof pick.operating_year === "number"
                ? pick.operating_year
                : year;
            return (
              <div key={pick.user_name} className="mb-3 break-words">
                <b>
                  {pickYear} {pick.user_name}의 픽 · {pick.title}
                </b>
                <p className="whitespace-pre-wrap mt-1">{pick.reason}</p>
              </div>
            );
          })}
        </PetPopup>
      )}
    </>
  );
});
