import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, Play, Search, Shuffle } from "lucide-react";
import { ReaderLink as Link } from "@/components/Reader";
import { EpisodeCover } from "@/components/EpisodeCover";
import { PLATFORM_LABELS } from "@/components/badges";
import { ErrorState } from "@/components/shell";
import { api } from "@/lib/api";
import { sourceAt, timestampLabel } from "@/lib/bulletin";
import { formatCount, formatDuration } from "@/lib/utils";

// A decorative sound motif. Only the time marker comes from the source.
const waveform = Array.from({ length: 144 }, (_, i) => {
  const envelope = Math.abs(Math.sin(i * .087) * Math.cos(i * .134));
  const height = 2 + (6 + 22 * envelope) * (.45 + .55 * Math.abs(Math.sin(i * 13.12)));
  return `M${i * 3 + 1.5} ${32 - height}v${2 * height}`;
}).join("");

// A stable, reviewed example independent of the random picks. Self-hosted
// catalogs may use the same numeric ID for a completely different recording.
const lesson = { id: 6791, source: "https://www.youtube.com/watch?v=NNnIGh9g6fA" };

function Feature() {
  const [index, setIndex] = useState(0);
  const preview = useQuery({
    queryKey: ["bulletin", lesson.id, undefined, "auto"],
    queryFn: () => api.getBulletin(lesson.id),
    staleTime: 5 * 60_000,
  });
  const item = preview.data;
  if (preview.isLoading) return <div role="status" aria-label="Loading preview" className="feature animate-pulse" />;
  if (!item || item.source_url !== lesson.source) {
    return (
      <div className="space-y-4">
        <h2 className="display-title">Explore the library</h2>
        <p className="text-muted-foreground">Pick a video or podcast to read its key ideas, full notes and sources.</p>
        <Link className="text-action mr-5" to="/browse">Browse summaries <ArrowRight size={16} /></Link>
        <Link className="text-action" to="/collections">Explore collections <ArrowRight size={16} /></Link>
      </div>
    );
  }
  const points = item.bulletin_points;
  const position = index < points.length ? index : 0;
  const point = points[position];
  const time = point?.timestamp;
  const duration = item.duration_s;
  const marker = time != null && duration && time >= 0 && time <= duration ? time / duration : null;
  const canJump = time != null && time >= 0 && ["youtube", "bilibili"].includes(item.platform);
  const playLabel = canJump ? `Play original at ${timestampLabel(time)}` : "Open original";
  const href = `/bulletin/${item.id}` + (item.reading_summary?.status === "done" ? "" : "?view=overview");
  return (
    <article className="feature" aria-label="Featured summary">
      <Link to={href} className="group flex items-center gap-4">
        <EpisodeCover item={item} small />
        <div className="min-w-0">
          <p className="mb-1 truncate text-xs text-muted-foreground">{item.author || item.platform}{duration ? ` · ${formatDuration(duration)}` : ""}</p>
          <h2 className="line-clamp-3 text-base font-semibold leading-snug group-hover:text-primary sm:text-lg">{item.source_title || item.title}</h2>
        </div>
      </Link>
      <a className="feature-wave" href={canJump ? sourceAt(item.source_url, time) : item.source_url}
        target="_blank" rel="noreferrer" aria-label={`${item.author || "Source"} · ${playLabel}`} title={playLabel}>
        <svg viewBox="0 0 432 64" preserveAspectRatio="none" className="h-full w-full">
          <path d={waveform} stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
        </svg>
        {marker != null && <span style={{ left: `${marker * 100}%` }} />}
      </a>
      <div aria-live="polite" aria-atomic="true" className="flex-1">
        <div className="flex items-center gap-x-2 text-xs font-semibold text-primary sm:gap-x-3 sm:text-[13px]">
          {canJump && (
            <a className="inline-flex min-h-11 items-center gap-1.5 underline-offset-4 hover:underline"
              href={sourceAt(item.source_url, time)} target="_blank" rel="noreferrer"
              aria-label={playLabel}>
              <Play size={12} fill="currentColor" /> {timestampLabel(time)} <ArrowUpRight size={14} />
            </a>
          )}
          <span className="text-muted-foreground">{point ? <><span className="hidden min-[370px]:inline">Key point </span>{position + 1} of {points.length}</> : "Overview"}</span>
          {points.length > 1 && (
            <div className="-mr-2 ml-auto flex text-foreground">
              <button className="round-action" aria-label="Previous key point" onClick={() => setIndex((position + points.length - 1) % points.length)}><ChevronLeft size={18} /></button>
              <button className="round-action" aria-label="Next key point" onClick={() => setIndex((position + 1) % points.length)}><ChevronRight size={18} /></button>
            </div>
          )}
        </div>
        <p className="feature-text">{point?.text || item.bulletin_overview || item.subhead || item.tldr}</p>
      </div>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-2 border-t pt-2">
        <Link to={href} className="text-action">Read summary <ArrowRight size={16} /></Link>
        <a className="text-action text-muted-foreground" href={item.source_url} target="_blank" rel="noreferrer">
          Original <ArrowUpRight size={15} />
        </a>
      </div>
    </article>
  );
}

export function PublicHome() {
  const navigate = useNavigate();
  const picks = useQuery({
    queryKey: ["home-balanced-english-picks"],
    queryFn: () => api.browseItems({ status: "done", sort: "popular_random", limit: 9 }),
    // Keep the same reading list when returning from a summary.
    staleTime: Infinity,
  });
  const items = (picks.data ?? []).filter(item => item.source_url !== lesson.source).slice(0, 8);

  return (
    <>
      <section className="home-intro">
        <div className="min-w-0">
          <h1>Less watching.<br /><em>More understanding.</em></h1>
          <p className="intro-copy">
            Read video and podcast summaries. Jump to the moments behind each idea.
          </p>
          <form role="search" className="home-search" onSubmit={event => {
            event.preventDefault();
            const q = String(new FormData(event.currentTarget).get("q") || "").trim();
            navigate(q ? `/browse?${new URLSearchParams({ q })}` : "/browse");
          }}>
            <Search size={19} className="shrink-0 text-muted-foreground" aria-hidden />
            <input name="q" type="search" aria-label="Search public summaries" placeholder="Search topics…" />
            <button type="submit" className="ink-button">Search</button>
          </form>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 text-[13px] text-muted-foreground">
            Try
            {["OpenAI", "Space", "Economics"].map(q => (
              <Link key={q} to={`/browse?q=${q}`} className="inline-flex min-h-11 items-center underline decoration-border underline-offset-4 hover:text-primary">{q}</Link>
            ))}
          </div>
        </div>
        <Feature />
      </section>
      <section aria-labelledby="popular-heading" className="border-t pb-12 pt-7">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-x-3">
          <h2 id="popular-heading" className="display-title">Popular picks</h2>
          <div className="flex items-center gap-3 sm:gap-6">
            <button className="text-action text-muted-foreground" disabled={picks.isFetching} onClick={() => picks.refetch()} aria-label="Shuffle picks">
              <Shuffle size={16} className={picks.isFetching ? "animate-pulse" : ""} /><span className="hidden sm:inline">Shuffle</span>
            </button>
            <Link className="text-action" to="/browse">View all <ArrowRight size={16} /></Link>
          </div>
        </div>
        {picks.isError && <ErrorState compact message="Couldn’t load popular summaries." onRetry={() => picks.refetch()} />}
        <div className="grid grid-cols-1 gap-x-5 gap-y-8 sm:grid-cols-2 lg:grid-cols-4" aria-busy={picks.isFetching}>
          {picks.isLoading && [1, 2, 3, 4].map(n => <div key={n} className="aspect-video animate-pulse rounded-md bg-muted" />)}
          {items.map(item => (
            <article key={item.id} className="min-w-0">
              <Link to={`/bulletin/${item.id}`} className="group block">
                <EpisodeCover item={item} />
                <p className="mb-1.5 mt-3 truncate text-[13px] text-muted-foreground">
                  {item.author || PLATFORM_LABELS[item.platform]}
                  {!!item.view_count && ` · ${formatCount(item.view_count)} views`}
                </p>
                <h3 className="text-[17px] font-semibold leading-snug group-hover:text-primary [overflow-wrap:anywhere]">{item.headline || item.title}</h3>
              </Link>
              {item.subhead && <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-muted-foreground">{item.subhead}</p>}
            </article>
          ))}
        </div>
        {picks.data && !items.length && <p className="text-muted-foreground">No popular picks yet. Browse the full library for more summaries.</p>}
      </section>
      <footer className="flex flex-wrap items-center justify-between gap-x-8 border-t py-7 text-sm text-muted-foreground">
        <p>AI summaries can miss details. Check the linked sources for context.</p>
        <Link className="text-action" to="/login">Sign in to save summaries and track topics <ArrowRight size={16} /></Link>
      </footer>
    </>
  );
}
