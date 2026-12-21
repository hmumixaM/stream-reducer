import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, LayoutGrid, List, Plus, Radar, Search, Star } from "lucide-react";
import { api, type Item, type Platform } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { Button, Input, Select } from "@/components/ui";
import { EmptyState, ErrorState, InfiniteScrollSentinel, ItemGrid, SkeletonGrid, SkeletonRows } from "@/components/shell";
import { EpisodeCover } from "@/components/EpisodeCover";
import { ReaderLink as Link } from "@/components/Reader";
import { nextPageError } from "@/lib/useInfiniteScroll";
import { readerHref } from "@/lib/bulletin";
import { PLATFORM_LABELS, StatusBadge, WaitingBadge } from "@/components/badges";
import { cn, formatCount, formatDate } from "@/lib/utils";

const PLATFORMS: Platform[] = ["youtube", "bilibili", "apple_podcast", "xiaoyuzhou", "rss"];
const PAGE_SIZE = 60;
const BROWSE_VIEW_KEY = "sr_browse_view";
const SORTS = [
  { value: "published", label: "Publish date" },
  { value: "added", label: "Recently added" },
  { value: "priority", label: "Most requested" },
  { value: "views", label: "Most views" },
];

function readBrowseView() {
  try { return localStorage.getItem(BROWSE_VIEW_KEY) === "headlines"; }
  catch { return false; }
}

export function Browse() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") || "";
  const [search, setSearch] = useState(q);
  const [composing, setComposing] = useState(false);
  const [headlines, setHeadlines] = useState(readBrowseView);
  const platform = PLATFORMS.find(key => key === params.get("platform")) ?? "";
  const sort = SORTS.find(option => option.value === params.get("sort"))?.value ?? "published";
  const initialOffset = Math.max(0, Math.min(1000000, Math.floor(Number(params.get("offset")) || 0)));
  const me = useMe();
  const canAdd = !!me.data?.user;

  useEffect(() => {
    try { localStorage.setItem(BROWSE_VIEW_KEY, headlines ? "headlines" : "cards"); }
    catch { /* The current view still works with storage blocked. */ }
  }, [headlines]);

  useEffect(() => {
    setSearch(current => current.trim() === q ? current : q);
  }, [q]);

  // Commit pending text with any filter change, even before the debounce ends.
  const apply = (name?: "platform" | "sort", value?: string) => {
    const next = new URLSearchParams(params);
    next.delete("offset");
    if (search.trim()) next.set("q", search.trim());
    else next.delete("q");
    if (name && value) next.set(name, value);
    else if (name) next.delete(name);
    setParams(next, { replace: true });
  };
  useEffect(() => {
    if (composing || search.trim() === q) return;
    const timer = window.setTimeout(() => apply(), 300);
    return () => window.clearTimeout(timer);
  }, [search, params, composing]);

  const items = useInfiniteQuery({
    queryKey: ["browse", me.data?.user?.id, { q, platform, sort, initialOffset }],
    queryFn: ({ pageParam }) => api.browseItems({
      q: q || undefined, platform: platform || undefined, sort,
      order: "desc", limit: PAGE_SIZE, offset: pageParam,
    }),
    initialPageParam: initialOffset,
    getNextPageParam: (last, all) => last.length === PAGE_SIZE ? initialOffset + all.length * PAGE_SIZE : undefined,
    refetchInterval: query => query.state.data?.pages.some(page =>
      page.some(item => !["done", "excluded", "error"].includes(item.status))) ? 10000 : 60000,
  });

  const all = [...new Map(items.data?.pages.flat().map(item => [item.id, item])).values()];
  const results = all.map(item => <BrowseEntry key={item.id} item={item} canAdd={canAdd} headlines={headlines} />);
  const filter = search.trim();
  const viewSwitch = (
    <div className="flex" role="group" aria-label="Results view">
      <button className={cn("round-action", !headlines && "bg-accent")} aria-label="Cards" title="Cards" aria-pressed={!headlines} onClick={() => setHeadlines(false)}><LayoutGrid size={17} /></button>
      <button className={cn("round-action", headlines && "bg-accent")} aria-label="Headlines" title="Headlines" aria-pressed={headlines} onClick={() => setHeadlines(true)}><List size={19} /></button>
    </div>
  );
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <h1 className="display-title">Browse</h1>
        <form role="search" className="relative w-full sm:max-w-sm" onSubmit={event => { event.preventDefault(); apply(); }}>
          <Search size={17} className="absolute left-3 top-3.5 text-muted-foreground" aria-hidden />
          <Input type="search" value={search} onChange={event => setSearch(event.target.value)}
            onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
            aria-label="Search titles" placeholder="Search titles, shows or creators" className="h-11 bg-card pl-10 text-base" />
        </form>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <nav aria-label="Browse content" className="flex gap-1">
          <Link to="/browse" aria-current="page" className="reader-control bg-accent font-medium" aria-label="Videos & podcasts"><span className="hidden min-[360px]:inline">Videos &amp; podcasts</span><span className="min-[360px]:hidden">Episodes</span></Link>
          <Link to={filter ? `/articles?${new URLSearchParams({ q: filter })}` : "/articles"} className="reader-control">Articles</Link>
        </nav>
        <div className="sm:hidden">{viewSwitch}</div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <Select aria-label="Platform" className="h-11 min-w-0 flex-1 bg-card px-2 sm:hidden" value={platform} onChange={event => apply("platform", event.target.value)}>
            <option value="">All platforms</option>
            {PLATFORMS.map(p => <option key={p} value={p}>{PLATFORM_LABELS[p]}</option>)}
          </Select>
          <Select aria-label="Sort by" value={sort} onChange={event => apply("sort", event.target.value)} className="h-11 min-w-0 flex-1 bg-card px-2 sm:w-auto sm:flex-none">
            {SORTS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
          <div className="hidden sm:block">{viewSwitch}</div>
        </div>
      </div>
      <div className="mb-5 mt-2 flex flex-wrap items-center gap-x-5">
        <div className="hidden min-w-0 flex-wrap gap-x-5 py-1 sm:flex" role="group" aria-label="Platform">
          {(["", ...PLATFORMS] as const).map(p => (
            <button key={p} aria-pressed={p === platform} onClick={() => apply("platform", p === platform ? "" : p)}
              className={cn("min-h-11 shrink-0 text-sm hover:text-primary", platform === p ? "font-semibold text-primary" : "text-muted-foreground")}>
              {p ? PLATFORM_LABELS[p] : "All"}
            </button>
          ))}
        </div>
        {canAdd && filter && (
          <Link className="text-action ml-auto min-w-0 max-w-full text-primary" to={`/research?${new URLSearchParams({ view: "setup", topic: filter })}`}>
            <Radar size={16} className="shrink-0" /><span className="truncate">Track “{filter}”</span>
          </Link>
        )}
      </div>
      {items.isLoading ? (
        headlines ? <SkeletonRows count={6} /> : <SkeletonGrid count={8} />
      ) : items.isError && !all.length ? (
        <ErrorState message="Couldn’t load episodes." onRetry={() => items.refetch()} />
      ) : all.length ? (
        <>
          {headlines ? <div className="divide-y">{results}</div> : <ItemGrid className="gap-x-5 gap-y-8">{results}</ItemGrid>}
          <InfiniteScrollSentinel hasNextPage={!!items.hasNextPage} isFetchingNextPage={items.isFetchingNextPage}
            fetchNextPage={() => items.fetchNextPage()} error={nextPageError(items)}
            variant={headlines ? "rows" : "grid"} totalLabel={`${all.length} episode${all.length === 1 ? "" : "s"}`} />
        </>
      ) : (
        <EmptyState title="No matching episodes" description="Try another title, creator or platform."
          action={<Button variant="outline" className="min-h-11" onClick={() => { setSearch(""); setParams({}, { replace: true }); }}>Clear filters</Button>} />
      )}
    </div>
  );
}

function BrowseEntry({ item, canAdd, headlines }: { item: Item; canAdd: boolean; headlines: boolean }) {
  const title = item.title || item.headline || item.source_url;
  return (
    <article className={cn("flex min-w-0 gap-3", headlines ? "flex-col py-5 lg:flex-row lg:items-center" : "flex-col")}>
      <Link to={readerHref(item)} className={cn("group flex min-w-0 flex-1 gap-3", headlines ? "items-start sm:gap-5" : "flex-col")}>
        <div className={cn(headlines && "w-1/4 max-w-40 shrink-0")}>
          <EpisodeCover item={item} />
        </div>
        <div className="min-w-0">
          <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>{PLATFORM_LABELS[item.platform] || item.platform}</span>
            {item.status !== "done" && <StatusBadge status={item.status} />}
            {item.personal_status === "waiting" && item.status !== "done" && <WaitingBadge />}
            {item.author && <span className="truncate font-medium text-foreground/80">{item.author}</span>}
          </div>
          <h2 className="line-clamp-3 text-[17px] font-semibold leading-snug group-hover:text-primary [overflow-wrap:anywhere]">
            {headlines ? item.headline || title : title}
          </h2>
          {headlines && item.subhead && <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-muted-foreground">{item.subhead}</p>}
          <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs leading-5 text-muted-foreground">
            {item.published_at && <span>{formatDate(item.published_at)}</span>}
            {item.view_count != null && <span>{formatCount(item.view_count)} views</span>}
            {!!item.request_count && <span>{item.request_count} in libraries</span>}
            {!!item.interest_count && <span>{item.interest_count} interested</span>}
          </p>
        </div>
      </Link>
      {canAdd && <ItemActions item={item} />}
    </article>
  );
}

function ItemActions({ item }: { item: Item }) {
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: () => api.addItems([item.source_url]),
    onSuccess: () => {
      for (const key of ["browse", "items", "queue", "bulletin"]) qc.invalidateQueries({ queryKey: [key] });
    },
  });
  const interest = useMutation({
    mutationFn: () => api.toggleInterest(item.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["browse"] }),
  });
  return (
    <div>
      <div className="flex gap-2">
        <Button variant="outline" className="h-11 flex-1" disabled={item.saved || add.isPending} onClick={() => add.mutate()}>
          {item.saved ? <Check size={16} /> : <Plus size={16} />}
          {item.saved ? "In your library" : add.isPending ? "Adding…" : "Add to library"}
        </Button>
        <Button variant="outline" className="h-11 w-11" aria-pressed={!!item.is_interested}
          disabled={interest.isPending} onClick={() => interest.mutate()}
          aria-label="Mark interest" title="Mark interest to boost processing priority">
          <Star className={cn("h-4 w-4 shrink-0", item.is_interested && "fill-amber-400 text-amber-400")} />
        </Button>
      </div>
      {(add.isError || interest.isError) && <p role="alert" className="mt-1 text-sm text-danger">Change failed. Try again.</p>}
    </div>
  );
}
