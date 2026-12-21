import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import {
  ArrowDown,
  Bookmark,
  Check,
  Newspaper,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Settings2,
  X,
} from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { api, type BulletinCardItem, type BulletinFeed } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { dateLabel } from "@/lib/bulletin";
import { rssApi } from "@/lib/rss";
import {
  supportsInfiniteScroll,
  useInfiniteScroll,
} from "@/lib/useInfiniteScroll";
import { cn } from "@/lib/utils";
import { Button, Input, Select } from "@/components/ui";
import { BulletinCard } from "@/components/BulletinCard";
import { EmptyState, ErrorState, PageHeader } from "@/components/shell";

export function Bulletin() {
  const me = useMe();
  const userId = me.data?.user?.id;
  const language = me.data?.user?.preferred_language;
  const zh = language === "zh";
  const [params, setParams] = useSearchParams();
  const q = params.get("q") || "";
  // Source IDs refer to article feeds only, including in older shared links.
  const platform = params.get("platform") || (params.get("source") ? "article" : "");
  const source = platform === "article" ? params.get("source") || "" : "";
  const saved = params.get("saved") === "true";
  const filtered = !!(q || platform || saved);
  const [search, setSearch] = useState(q);
  useEffect(() => {
    setSearch(current => current.trim() === q ? current : q);
  }, [q]);
  useEffect(() => {
    if (search.trim() === q) return;
    const timer = window.setTimeout(() => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (search.trim()) next.set("q", search.trim());
          else next.delete("q");
          return next;
        },
        { replace: true },
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search, q, setParams]);
  const setFilter = (name: string, value: string) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (name === "platform" && value !== "article") next.delete("source");
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );
  const clearFilters = () => {
    setSearch("");
    const next = new URLSearchParams(params);
    for (const name of ["q", "platform", "source", "saved"]) next.delete(name);
    setParams(next, { replace: true });
  };
  const feed = useInfiniteQuery({
    queryKey: ["bulletin", "feed", userId, { language, q, platform, saved, source }],
    queryFn: ({ pageParam }) =>
      api.listBulletins({ cursor: pageParam, q, platform, saved, source }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    refetchInterval: 60_000,
  });
  const loadMoreRef = useInfiniteScroll({
    hasNextPage: Boolean(feed.hasNextPage),
    isFetchingNextPage: feed.isFetchingNextPage,
    fetchNextPage: () => feed.fetchNextPage({ cancelRefetch: false }),
    disabled: feed.isFetching || feed.isError,
  });
  const items = useMemo(
    () => [
      ...new Map(
        (feed.data?.pages.flatMap((page) => page.items) || []).map((item) => [
          `${item.content_type || "media"}:${item.id}`,
          item,
        ]),
      ).values(),
    ],
    [feed.data],
  );
  const groups = useMemo(() => {
    const result = new Map<string, BulletinCardItem[]>();
    for (const item of items) {
      const label = dateLabel(item.published_at || item.created_at, zh);
      result.set(label, [...(result.get(label) || []), item]);
    }
    return [...result];
  }, [items, zh]);

  return (
    <div className="bulletin-desk mx-auto max-w-5xl pb-14">
      <PageHeader
        title={zh ? "简报" : "Bulletin"}
        subtitle={zh ? "你关注和收藏的视频、播客与文章。" : "Videos, podcasts and articles you follow or save."}
        actions={<>
          <Link to="/subscriptions?tab=discover" className="reader-control border bg-card">
            <Plus size={16} />{zh ? "关注来源" : "Follow sources"}
          </Link>
          <Link to="/preferences" className="reader-control text-muted-foreground">
            <Settings2 size={16} />{zh ? "阅读偏好" : "Preferences"}
          </Link>
        </>}
      />

      <div className="desk-toolbar">
        <div
          className="flex items-center gap-1"
          role="group"
          aria-label={zh ? "内容范围" : "Content scope"}
        >
          <button
            className={cn("desk-tab", !saved && "is-active")}
            aria-pressed={!saved}
            onClick={() => setFilter("saved", "")}
          >
            {zh ? "全部简报" : "All bulletins"}
          </button>
          <button
            className={cn("desk-tab inline-flex items-center gap-1.5", saved && "is-active")}
            aria-pressed={saved}
            onClick={() => setFilter("saved", "true")}
          >
            <Bookmark size={14} />{zh ? "已收藏" : "Saved"}
          </button>
        </div>
        <button
          className="desk-icon-button ml-auto inline-flex h-11 w-11 items-center justify-center"
          onClick={() => feed.refetch()}
          disabled={feed.isFetching}
          aria-label={zh ? "刷新简报" : "Refresh bulletins"}
          title={zh ? "刷新简报" : "Refresh bulletins"}
        >
          <RefreshCw size={16} className={feed.isFetching ? "animate-spin" : ""} />
        </button>
        <div className="flex min-w-[min(100%,22rem)] flex-1 items-center justify-end gap-2">
          <div className="relative min-w-0 flex-1 lg:max-w-[320px]">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              maxLength={200}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={zh ? "标题或来源" : "Title or source"}
              aria-label={zh ? "搜索简报" : "Search bulletins"}
              className="h-11 bg-card pl-9 text-base sm:text-sm"
            />
          </div>
          <Select
            value={platform}
            onChange={(event) => setFilter("platform", event.target.value)}
            aria-label={zh ? "平台" : "Platform"}
            className="h-11 w-[43%] max-w-[150px] bg-card px-2"
          >
            <option value="">{zh ? "所有平台" : "All platforms"}</option>
            <option value="youtube">YouTube</option>
            <option value="bilibili">Bilibili</option>
            <option value="xiaoyuzhou">小宇宙</option>
            <option value="apple_podcast">Apple Podcasts</option>
            <option value="rss">RSS / Podcast</option>
            <option value="article">
              {zh ? "文章" : "Articles"}
            </option>
          </Select>
        </div>
      </div>
      {(source || search.trim()) && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3">
          {source && (
            <button
              className="reader-control bg-accent"
              onClick={() => setFilter("source", "")}
              aria-label={zh ? "清除文章来源筛选" : "Clear article source filter"}
            >
              {zh ? "只看所选来源" : "Selected article source"}<X size={14} />
            </button>
          )}
          {search.trim() && (
            <Link
              to={`/research?${new URLSearchParams({ view: "setup", topic: search.trim() })}`}
              className="reader-control ml-auto min-w-0 max-w-full text-primary"
            >
              <Radar size={16} className="shrink-0" />
              <span className="truncate">{zh ? `追踪「${search.trim()}」` : `Track “${search.trim()}”`}</span>
            </Link>
          )}
        </div>
      )}
      {feed.isLoading ? (
        <div
          aria-label={zh ? "加载简报" : "Loading bulletins"}
          className="space-y-5 py-6"
        >
          {[0, 1, 2].map((key) => (
            <div
              key={key}
              className="h-56 animate-pulse rounded-xl bg-muted/40"
            />
          ))}
        </div>
      ) : feed.isError && !items.length ? (
        <ErrorState
          message={
            zh ? "简报加载失败，请重试。" : "Bulletins could not be loaded."
          }
          onRetry={() => feed.refetch()}
        />
      ) : !items.length ? (
        <EmptyState
          icon={<Newspaper size={22} />}
          title={
            filtered
              ? zh
                ? "没有匹配的简报"
                : "No matching bulletins"
              : zh
                ? "第一份简报，从关注一个来源开始"
                : "Your first bulletin starts with a source"
          }
          description={
            q || platform
              ? zh ? "换个关键词，或清除筛选查看全部简报。" : "Try a different keyword or clear the filters to see all bulletins."
              : saved
                ? zh ? "点按简报上的书签即可收藏。" : "Select the bookmark on a bulletin to save it here."
                : zh ? "关注感兴趣的频道或专栏，新简报会自动出现在这里。" : "Follow a channel or newsletter to see new summaries here."
          }
          action={
            filtered ? (
              <Button className="min-h-11" variant="outline" onClick={clearFilters}>
                {zh ? "清除筛选" : "Clear filters"}
              </Button>
            ) : (
              <div className="flex flex-wrap justify-center gap-2">
                <Link to="/subscriptions?tab=discover" className="reader-control bg-primary text-primary-foreground">
                  {zh ? "浏览来源" : "Explore sources"}
                </Link>
                <Link to="/research?view=setup" className="reader-control border">
                  <Radar size={15} />{zh ? "追踪主题" : "Track a topic"}
                </Link>
              </div>
            )
          }
        />
      ) : (
        <div className="pt-3">
          {groups.map(([date, entries]) => (
            <section key={date} className="desk-day">
              <div className="desk-day-label">
                <span>{date}</span>
                <span className="text-muted-foreground">
                  {entries.length} {zh ? "篇" : entries.length === 1 ? "story" : "stories"}
                </span>
              </div>
              <div className="desk-timeline">
                {entries.map((item) => (
                  <BulletinCard
                    key={`${item.content_type || "media"}:${item.id}`}
                    item={item}
                    zh={zh}
                    saveAction={userId && <SaveBulletin item={item} zh={zh} userId={userId} />}
                  />
                ))}
              </div>
            </section>
          ))}
          {feed.isError && (
            <ErrorState
              compact
              message={
                zh
                  ? "未能加载更多内容，已加载的简报仍可阅读。"
                  : "More bulletins could not be loaded. Your current stories are still available."
              }
              onRetry={() =>
                feed.isFetchNextPageError
                  ? feed.fetchNextPage({ cancelRefetch: false })
                  : feed.refetch()
              }
            />
          )}
          {feed.hasNextPage ? (
            <div
              ref={loadMoreRef}
              className="mt-8 flex min-h-12 items-center justify-center"
              role="status"
              aria-live="polite"
            >
              {!feed.isError &&
                (feed.isFetchingNextPage ? (
                  <p className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                    <RefreshCw size={14} className="animate-spin" />
                    {zh ? "正在加载更早的简报…" : "Loading earlier bulletins…"}
                  </p>
                ) : !supportsInfiniteScroll ? (
                  <Button
                    variant="outline"
                    onClick={() => feed.fetchNextPage({ cancelRefetch: false })}
                    disabled={feed.isFetching}
                  >
                    <ArrowDown size={14} />
                    {zh ? "更早的简报" : "Earlier bulletins"}
                  </Button>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {zh
                      ? "继续向下滚动，加载更早的简报"
                      : "Scroll to load earlier bulletins"}
                  </p>
                ))}
            </div>
          ) : (
            !feed.isError && (
              <p className="desk-end">
                <Check size={14} />
                {zh ? "已读到这份信息流的起点" : "You’ve reached the beginning"}
              </p>
            )
          )}
        </div>
      )}
    </div>
  );
}

function SaveBulletin({ item, zh, userId }: { item: BulletinCardItem; zh: boolean; userId: number }) {
  const client = useQueryClient();
  const article = item.content_type === "article";
  const save = useMutation({
    mutationFn: async () => {
      if (article) {
        await rssApi(`/articles/${item.id}`, { saved: true }, "PATCH");
      } else {
        const added = await api.addItems([item.source_url]);
        if (!added.some(entry => entry.id === item.id)) throw new Error("Missing library item");
      }
    },
    onSuccess: async () => {
      // Keep the reader's place. Refreshing every page of a long feed can shift it.
      const feedKey = ["bulletin", "feed", userId];
      const feeds = { queryKey: [...feedKey, { saved: false }] };
      // Ignore stale snapshots, including next-page loads built on the old pages.
      // Leave first loads alone. The scroll observer resumes pagination when idle.
      await client.cancelQueries({ ...feeds, predicate: query => !!query.state.data });
      client.setQueriesData<InfiniteData<BulletinFeed>>(
        feeds,
        data => data && ({
          ...data,
          pages: data.pages.map(page => ({
            ...page,
            items: page.items.map(entry =>
              entry.id === item.id && (entry.content_type === "article") === article
                ? { ...entry, saved: true }
                : entry,
            ),
          })),
        }),
      );
      client.invalidateQueries({ queryKey: [...feedKey, { saved: true }] });
      if (article) {
        client.invalidateQueries({ queryKey: ["rss"] });
      } else {
        client.invalidateQueries({ queryKey: ["bulletin", item.id] });
        client.invalidateQueries({ queryKey: ["item", item.id] });
        client.invalidateQueries({ queryKey: ["items"] });
        client.invalidateQueries({ queryKey: ["browse"] });
      }
    },
  });
  const label = item.saved
    ? zh ? "已收藏" : "Saved"
    : save.isPending
      ? zh ? "收藏中…" : "Saving…"
      : article
        ? zh ? "收藏文章" : "Save article"
        : zh ? "加入知识库" : "Save to library";
  return (
    <>
      <button
        type="button"
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md px-2 text-xs hover:bg-accent disabled:cursor-default disabled:text-primary disabled:hover:bg-transparent"
        onClick={() => save.mutate()}
        disabled={item.saved || save.isPending}
        aria-label={label}
        title={label}
      >
        {save.isPending ? <RefreshCw size={16} className="animate-spin" /> : <Bookmark size={17} className={item.saved ? "fill-current" : ""} />}
        <span className="hidden sm:inline">{label}</span>
      </button>
      {save.isError && !item.saved && (
        <span role="alert" className="w-full text-danger">
          {zh ? "收藏失败，请点按书签重试。" : "Couldn’t save. Select the bookmark to retry."}
        </span>
      )}
    </>
  );
}
