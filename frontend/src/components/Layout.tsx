import { usePublicMetadata } from "@/lib/seo";
import { useState, useEffect, useRef, Suspense } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  LayoutGrid,
  Bookmark,
  Clock,
  Compass,
  Search as SearchIcon,
  Network,
  Highlighter,
  ListChecks,
  Rss,
  BarChart3,
  Settings as SettingsIcon,
  Plus,
  FolderKanban,
  Moon,
  Sun,
  Menu,
  X,
  LogOut,
  Shield,
  Radar,
  Newspaper,
  MessageSquarePlus,
} from "lucide-react";
import { api } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { forgetSession } from "@/lib/session";
import { MIRROR } from "@/lib/mirror";
import { Button, Card, Select, Spinner } from "@/components/ui";
import { SkeletonGrid } from "@/components/shell";
import { cn } from "@/lib/utils";
import { Wordmark } from "@/components/Wordmark";
import { FeedbackDialog } from "@/components/FeedbackDialog";
import { ReaderScrollRestoration } from "@/components/Reader";
import { GuestLoginGuide } from "@/components/GuestLoginGuide";

const SECTIONS = ["main", "discover", "system"] as const;
type Section = (typeof SECTIONS)[number];

const SECTION_LABELS: Record<Section, string> = {
  main: "Content",
  discover: "Discover",
  system: "System",
};

const NAV: {
  to: string;
  label: string;
  icon: typeof LayoutGrid;
  section: Section;
  end?: boolean;
  admin?: boolean;
}[] = [
  { to: "/bulletin", label: "Bulletin", icon: Newspaper, section: "main" },
  { to: MIRROR ? "/" : "/timeline", label: "Source feed", icon: Clock, section: "main", end: true },
  { to: "/research", label: "Agents", icon: Radar, section: "main" },
  { to: "/subscriptions", label: "Sources", icon: Rss, section: "main" },
  { to: "/library", label: "Knowledge base", icon: Bookmark, section: "main" },
  { to: "/browse", label: "Browse", icon: Compass, section: "discover" },
  { to: "/articles", label: "Articles", icon: Newspaper, section: "discover" },
  { to: "/collections", label: "Collections", icon: FolderKanban, section: "discover" },
  { to: "/search", label: "Search", icon: SearchIcon, section: "discover" },
  { to: "/graph", label: "Graph", icon: Network, section: "discover" },
  { to: "/annotations", label: "Highlights", icon: Highlighter, section: "discover" },
  { to: "/queue", label: "Queue", icon: ListChecks, section: "system" },
  { to: "/stats", label: "Stats", icon: BarChart3, section: "system" },
  // Admin-only entries (settings exposes provider endpoint/keys).
  { to: "/admin", label: "Admin", icon: Shield, section: "system", admin: true },
  { to: "/preferences", label: "Preferences", icon: SettingsIcon, section: "system" },
  { to: "/settings", label: "Settings", icon: SettingsIcon, section: "system", admin: true },
];

// The public mirror is read-only and has no follows, so `/` stays the mirrored
// library rather than a timeline; browsing, search, and the graph are reachable.
const MIRROR_NAV = new Set(["/", "/search", "/graph"]);
// Anonymous visitors can browse the global catalog and channel directory.
const PUBLIC_NAV = NAV.filter(({ to }) => ["/browse", "/articles", "/collections", "/subscriptions"].includes(to))
  .sort((a, b) => Number(a.to === "/subscriptions") - Number(b.to === "/subscriptions"));
const MIRROR_LABELS: Record<string, string> = { "/": "Library" };

function AddDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [text, setText] = useState("");
  const [folderId, setFolderId] = useState<string>("");
  const qc = useQueryClient();
  const urls = text.split(/[\s,]+/).map((u) => u.trim()).filter(Boolean);
  const groups = useQuery({
    queryKey: ["groups"],
    queryFn: () => api.listGroups(),
    enabled: open,
  });
  const mutation = useMutation({
    mutationFn: (list: string[]) =>
      api.addItems(list, folderId ? Number(folderId) : null),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["items"] });
      qc.invalidateQueries({ queryKey: ["queue"] });
      setText("");
      onClose();
    },
  });
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 animate-fade-in"
      onClick={onClose}
    >
      <Card className="w-full max-w-lg max-h-[90vh] overflow-y-auto p-5" onClick={(e) => e.stopPropagation()}>
        <h2 className="mb-1 text-lg font-semibold">Add content</h2>
        <p className="mb-4 text-sm text-muted-foreground">
          Paste one or more YouTube, Bilibili, Apple Podcast, 小宇宙, or direct
          media URLs — one per line. A playlist or whole podcast show expands
          into a folder of episodes. Tracking params are stripped automatically.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (urls.length) mutation.mutate(urls);
          }}
          className="space-y-3"
        >
          <textarea
            autoFocus
            rows={5}
            placeholder={"https://www.youtube.com/watch?v=...\nhttps://www.bilibili.com/video/BV..."}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Add to folder
            </span>
            <Select value={folderId} onChange={(e) => setFolderId(e.target.value)}>
              <option value="">No folder (Unfiled)</option>
              {(groups.data ?? []).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title || "Folder"}
                </option>
              ))}
            </Select>
          </label>
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">
              {urls.length} URL{urls.length === 1 ? "" : "s"}
            </span>
            <Button type="submit" disabled={mutation.isPending || urls.length === 0}>
              {mutation.isPending ? <Spinner /> : `Add ${urls.length || ""}`.trim()}
            </Button>
          </div>
        </form>
        {mutation.isError && (
          <p className="mt-2 text-sm text-danger">{String(mutation.error)}</p>
        )}
      </Card>
    </div>
  );
}

export function Layout() {
  const [addOpen, setAddOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const drawer = useRef<HTMLDialogElement>(null);
  const location = useLocation();
  usePublicMetadata(location.pathname, location.search, !MIRROR);

  const [dark, setDark] = useState(
    () => document.documentElement.classList.contains("dark"),
  );
  
  const me = useMe();
  const authed = !!me.data?.user;
  const isAdmin = !!me.data?.user?.is_admin;
  const zh = me.data?.user?.preferred_language === "zh";

  const queue = useQuery({
    queryKey: ["queue", "count"],
    queryFn: api.queueCount,
    refetchInterval: 4000,
    enabled: !MIRROR && authed,
  });
  const active = queue.data?.active ?? 0;

  const guest = !MIRROR && !authed;
  const navItems = MIRROR
    ? NAV.filter((item) => MIRROR_NAV.has(item.to))
    : authed
      ? NAV.filter((item) => !item.admin || isAdmin)
      : PUBLIC_NAV;

  const logout = async () => {
    await api.logout();
    forgetSession();
    window.location.href = "/login";
  };

  const toggleTheme = () => {
    document.documentElement.classList.toggle("dark");
    const nextDark = document.documentElement.classList.contains("dark");
    setDark(nextDark);
    try { localStorage.setItem("sr-theme", nextDark ? "dark" : "light"); } catch { /* Theme still works without storage. */ }
  };

  useEffect(() => {
    drawer.current?.close();
  }, [location]);

  const themeLabel = dark ? "Switch to light mode" : "Switch to dark mode";
  const themeButton = (
    <button type="button" aria-label={themeLabel} title={themeLabel} className="round-action" onClick={toggleTheme}>
      {dark ? <Sun size={19} /> : <Moon size={18} />}
    </button>
  );
  const signIn = <NavLink className="ink-button" to="/login" state={{ returnTo: location.pathname + location.search + location.hash }}>Sign in</NavLink>;
  const publicLinks = navItems.map(({ to, label }) => (
    <NavLink key={to} to={to} className="public-link" onClick={() => drawer.current?.close()}>{label}</NavLink>
  ));
  const openMenu = (
    <button type="button" aria-label="Open navigation" aria-haspopup="dialog" className="round-action md:hidden" onClick={() => drawer.current?.showModal()}>
      <Menu size={21} />
    </button>
  );

  const sidebar = (
    <>
      {!MIRROR && authed && (
        <Button className="mb-4 w-full" onClick={() => { setAddOpen(true); drawer.current?.close(); }}>
          <Plus className="h-4 w-4" /> Add content
        </Button>
      )}
      <nav aria-label="Main navigation" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        {SECTIONS.map((section) => {
          const entries = navItems.filter((item) => item.section === section);
          if (entries.length === 0) return null;
          return (
            <div key={section} className="flex flex-col gap-1">
              {/* Group labels only earn their space once a group has siblings. */}
              {navItems.length > 3 && (
                <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                  {SECTION_LABELS[section]}
                </p>
              )}
              {entries.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    cn(
                      "relative flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                      "before:absolute before:left-0 before:top-1/2 before:h-5 before:w-0.5 before:-translate-y-1/2 before:rounded-full before:transition-colors",
                      isActive
                        ? "bg-accent text-accent-foreground before:bg-primary"
                        : "text-muted-foreground before:bg-transparent hover:bg-accent/60 hover:text-foreground",
                    )
                  }
                >
                  <item.icon className="h-4 w-4 shrink-0" />
                  {(MIRROR && MIRROR_LABELS[item.to]) || item.label}
                  {item.to === "/queue" && active > 0 && (
                    <span className="ml-auto rounded-full bg-primary px-1.5 text-xs text-primary-foreground">
                      {active}
                    </span>
                  )}
                </NavLink>
              ))}
            </div>
          );
        })}
      </nav>
      <div className="mt-auto space-y-1 border-t border-border pt-2">
        {authed && (
          <p className="truncate px-3 pt-1 text-xs text-muted-foreground" title={me.data!.user!.email}>
            {me.data!.user!.email}
          </p>
        )}
        {authed && (
          <Button variant="ghost" size="sm" className="w-full justify-start" onClick={() => { setFeedbackOpen(true); drawer.current?.close(); }}>
            <MessageSquarePlus className="h-4 w-4" /> {zh ? "反馈" : "Feedback"}
          </Button>
        )}
        <Button variant="ghost" size="sm" className="w-full justify-start" onClick={toggleTheme}>
          {dark ? <Sun size={16} /> : <Moon size={16} />}{dark ? "Light mode" : "Dark mode"}
        </Button>
        {authed && (
          <Button variant="ghost" size="sm" className="w-full justify-start" onClick={logout}>
            <LogOut className="h-4 w-4" /> Sign out
          </Button>
        )}
      </div>
    </>
  );

  return (
    <div className={cn("flex min-h-screen flex-col", guest ? "public-shell" : "md:flex-row")}>
      <a href="#main" className="sr-only z-50 bg-card focus:not-sr-only focus:absolute focus:p-4">Skip to content</a>
      {guest ? (
        <header className="public-header">
          <div className="page-width flex items-center justify-between">
            <Wordmark />
            <nav className="hidden items-center gap-7 md:flex" aria-label="Main navigation">{publicLinks}</nav>
            <div className="flex items-center gap-1 sm:gap-3">
              <div className="hidden sm:block">{themeButton}</div>
              {signIn}
              {openMenu}
            </div>
          </div>
        </header>
      ) : (
        <>
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-background px-4 md:hidden">
            <Wordmark />
            <div className="flex items-center">
              {!MIRROR && <button className="round-action" aria-label="Add content" onClick={() => setAddOpen(true)}><Plus size={20} /></button>}
              {openMenu}
            </div>
          </header>
          <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col self-start border-r bg-card/50 p-4 md:flex">
            <div className="mb-6 mt-1"><Wordmark /></div>
            {sidebar}
          </aside>
        </>
      )}
      <dialog ref={drawer} aria-label="Navigation" className="navigation-drawer" onClick={event => {
        if (event.target === event.currentTarget) drawer.current?.close();
      }}>
        <div className="flex h-full flex-col p-4">
          <div className="mb-5 flex items-center justify-between">
            <Wordmark />
            <button className="round-action" onClick={() => drawer.current?.close()} aria-label="Close navigation"><X size={20} /></button>
          </div>
          {guest ? <>
            <nav className="grid gap-1" aria-label="Main navigation">{publicLinks}</nav>
            <div className="mt-auto flex items-center justify-between border-t pt-4">{signIn}{themeButton}</div>
          </> : sidebar}
        </div>
      </dialog>
      <ReaderScrollRestoration />
      <main id="main" tabIndex={-1} className="min-w-0 flex-1 outline-none">
        <div className={guest ? cn("page-width", location.pathname !== "/" && "py-6 md:py-9") : "mx-auto w-full max-w-7xl p-4 md:p-6"}>
          <Suspense fallback={<SkeletonGrid count={6} />}>
            <Outlet />
          </Suspense>
          {guest && /^\/(?:items|bulletin|rss\/articles)\/\d+/.test(location.pathname) && <GuestLoginGuide />}
        </div>
      </main>

      {!MIRROR && <AddDialog open={addOpen} onClose={() => setAddOpen(false)} />}
      {authed && me.data?.user && (
        <FeedbackDialog open={feedbackOpen} email={me.data.user.email} zh={zh} onClose={() => setFeedbackOpen(false)} />
      )}
    </div>
  );
}
