import { useState } from "react";
import { AudioLines } from "lucide-react";
import type { Item } from "@/lib/api";
import { formatDuration, cn } from "@/lib/utils";

export function EpisodeCover({ item, small = false }: { item: Pick<Item, "thumbnail" | "duration_s">; small?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <div className={cn("relative grid aspect-video shrink-0 place-items-center overflow-hidden rounded-md bg-muted text-muted-foreground", small && "w-20 sm:w-24")}>
      {item.thumbnail && failed !== item.thumbnail ? (
        <img src={item.thumbnail} onError={() => setFailed(item.thumbnail!)} loading={small ? "eager" : "lazy"}
          alt="" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
      ) : <AudioLines size={small ? 20 : 32} aria-hidden />}
      {!small && !!item.duration_s && (
        <span className="absolute bottom-2 right-2 rounded bg-black/75 px-1.5 py-0.5 text-xs font-medium tabular-nums text-white">
          {formatDuration(item.duration_s)}
        </span>
      )}
    </div>
  );
}
