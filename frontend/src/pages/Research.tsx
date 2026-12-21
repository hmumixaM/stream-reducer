import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ExternalLink,
  Play,
  Plus,
  Radar,
  Sparkles,
  Trash2,
  ChevronRight,
  Newspaper,
} from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { api, type ResearchAgent, type ResearchAsk, type ResearchBrief } from "@/lib/api";
import { Badge, Button, Card, Input, Select, Spinner, Switch } from "@/components/ui";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  SectionHeader,
} from "@/components/shell";
import { cn, formatDate } from "@/lib/utils";

type View = "feed" | "setup";

export function Research() {
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get("view") === "setup" ? "setup" : "feed";
  const topic = searchParams.get("topic")?.trim() || "";
  const setView = (next: View) => {
    const params = new URLSearchParams(searchParams);
    if (next === "setup") params.set("view", "setup");
    else params.delete("view");
    setSearchParams(params, { replace: true });
  };
  const queryClient = useQueryClient();
  const briefs = useQuery({ queryKey: ["research", "feed"], queryFn: () => api.listResearchBriefs(60), enabled: view === "feed" });
  const coverage = useQuery({ queryKey: ["research", "coverage"], queryFn: api.listResearchCoverage });
  const agents = useQuery({ queryKey: ["research", "agents"], queryFn: api.listResearchAgents });
  const asks = useQuery({ queryKey: ["research", "asks"], queryFn: api.listResearchAsks, enabled: view === "feed" });
  const hasAssignments = !!coverage.data?.length || !!agents.data?.some((agent) => agent.enabled);
  const run = useMutation({
    mutationFn: api.runResearch,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["research", "feed"] }),
  });

  const refresh = () => {
    if (!run.isPending) run.reset();
    return queryClient.invalidateQueries({ queryKey: ["research"] });
  };

  return (
    <div className="mx-auto max-w-5xl [overflow-wrap:anywhere]">
      <PageHeader
        title="Research agents"
        subtitle="Agents check up to 200 videos and podcasts from the past 14 days across the public catalog."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link to="/bulletin" className="reader-control">
              <Newspaper className="h-4 w-4" /> Bulletin
            </Link>
            {hasAssignments && (
              <Button className="h-11" onClick={() => run.mutate()} disabled={run.isPending}>
                {run.isPending ? <Spinner /> : <Play className="h-4 w-4" />}
                {run.isPending ? "Checking for matches…" : "Run research"}
              </Button>
            )}
          </div>
        }
      />

      <div className="mb-5 flex flex-wrap gap-1 border-b pb-3" role="group" aria-label="Research views">
        <button type="button" className={cn("desk-tab", view === "feed" && "is-active")} aria-pressed={view === "feed"} onClick={() => setView("feed")}>Brief feed</button>
        <button type="button" className={cn("desk-tab", view === "setup" && "is-active")} aria-pressed={view === "setup"} onClick={() => setView("setup")}>Manage tracking</button>
      </div>

      {(coverage.isError || agents.isError) && (
        <ErrorState compact message="Could not load tracking settings." onRetry={() => { coverage.refetch(); agents.refetch(); }} />
      )}
      {run.isError && <ErrorState compact message={`Research run failed: ${run.error.message}`} onRetry={() => run.mutate()} />}
      {run.isSuccess && (
        <p className="mb-4 text-sm text-muted-foreground" role="status">
          {run.data.created ? `Added ${run.data.created} new brief${run.data.created === 1 ? "" : "s"}.` : "No new matches yet."}
          {run.data.created > 0 && view === "setup" && <button className="reader-control text-primary" onClick={() => setView("feed")}>View briefs</button>}
        </p>
      )}

      {/* Keep drafts and in-flight responses when switching views. */}
      <div hidden={view !== "feed"} className="space-y-6">
        <AskResearch asks={asks.data ?? []} isLoading={asks.isLoading} onChanged={() => asks.refetch()} />
        {asks.isError && <ErrorState compact message="Could not load your last question." onRetry={() => asks.refetch()} />}
        {view === "feed" && (
          <BriefFeed briefs={briefs.data ?? []} hasAssignments={hasAssignments} isLoading={briefs.isLoading} isError={briefs.isError} onRetry={() => briefs.refetch()} onSetup={() => setView("setup")} />
        )}
      </div>
      <div hidden={view !== "setup"}>
        {(coverage.isLoading || agents.isLoading) && <LoadingState label="Loading research setup…" />}
        {coverage.data && agents.data && (
          <ResearchSetup topic={topic} coverage={coverage.data} agents={agents.data} onChanged={refresh} />
        )}
      </div>
    </div>
  );
}

function AskResearch({ asks, isLoading, onChanged }: { asks: ResearchAsk[]; isLoading: boolean; onChanged: () => void }) {
  const [question, setQuestion] = useState("");
  const ask = useMutation({ mutationFn: () => api.askResearch(question), onSuccess: () => { setQuestion(""); onChanged(); } });
  return (
    <Card className="p-4 sm:p-5">
      <SectionHeader title="Ask your library" subtitle="Get a cited answer from up to 200 recent summaries you saved or followed." />
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); if (!ask.isPending && question.trim().length >= 3) ask.mutate(); }}>
        <Input className="h-11 text-base" value={question} minLength={3} maxLength={120} disabled={ask.isPending} onChange={(event) => setQuestion(event.target.value)} placeholder="How much power do data centers need?" aria-label="Research question" />
        <Button className="h-11 shrink-0 whitespace-nowrap" type="submit" disabled={ask.isPending || question.trim().length < 3}>{ask.isPending ? <Spinner /> : <Sparkles className="h-4 w-4" />} {ask.isPending ? "Searching…" : "Ask"}</Button>
      </form>
      {ask.isError && <p className="mt-2 text-sm text-danger" role="alert">{ask.error.message}</p>}
      {ask.data ? <AskAnswer ask={ask.data} /> : !isLoading && !ask.isPending && asks[0] && (
        <details className="mt-3 border-t pt-2">
          <summary className="cursor-pointer py-3 text-sm text-muted-foreground">Last question · {asks[0].question}</summary>
          <AskAnswer ask={asks[0]} previous />
        </details>
      )}
    </Card>
  );
}

function AskAnswer({ ask, previous = false }: { ask: ResearchAsk; previous?: boolean }) {
  return (
    <div className="mt-3 text-sm" aria-live="polite">
      {!previous && <h3 className="border-t pt-4 font-medium">{ask.question}</h3>}
      <p className="mt-2 max-w-prose whitespace-pre-wrap leading-7">
        {ask.answer.split(/(\[\d+\])/).map((part, index) => {
          const source = index % 2 ? ask.sources[Number(part.slice(1, -1)) - 1] : undefined;
          return source ? (
            <a key={index} href={source.source_url} title={source.title} target="_blank" rel="noreferrer" className="font-medium text-primary underline underline-offset-2">{part}</a>
          ) : part;
        })}
      </p>
      {ask.sources.length > 0 && (
        <ol className="mt-4 border-t pt-2" aria-label="Answer sources">
          {ask.sources.map((source, index) => (
            <li key={source.item_id}>
              <a href={source.source_url} target="_blank" rel="noreferrer" className="flex min-h-11 items-center gap-2 py-2 text-primary hover:underline">
                <span className="tabular-nums">[{index + 1}]</span>
                {source.title}
                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              </a>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function BriefFeed({
  briefs,
  hasAssignments,
  isLoading,
  isError,
  onRetry,
  onSetup,
}: {
  briefs: ResearchBrief[];
  hasAssignments: boolean;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  onSetup: () => void;
}) {
  if (isLoading) return <LoadingState label="Loading your research feed…" />;
  if (isError) return <ErrorState message="Research briefs could not be loaded." onRetry={onRetry} />;
  if (!briefs.length) {
    return (
      <EmptyState
        icon={<Radar className="h-5 w-5" />}
        title={hasAssignments ? "No matching briefs yet" : "What would you like to track?"}
        description={hasAssignments ? "Run research to check now, or adjust your keywords to find more matches." : "Add a topic, company or person. New matches will appear here with links to the original sources."}
        action={<Button className="min-h-11" variant="outline" onClick={onSetup}><Plus className="h-4 w-4" /> {hasAssignments ? "Manage tracking" : "Set up tracking"}</Button>}
      />
    );
  }
  return (
    <div>
      <SectionHeader title="Latest briefs" />
      <div className="relative space-y-5 before:absolute before:bottom-4 before:left-[0.45rem] before:top-4 before:w-px before:bg-border">
        {briefs.map((brief) => <BriefCard key={brief.id} brief={brief} />)}
      </div>
    </div>
  );
}

function BriefCard({ brief }: { brief: ResearchBrief }) {
  const label = brief.coverage_label || brief.agent_name || brief.matched_text || "Research brief";
  const points = brief.bulletin.length ? brief.bulletin : brief.key_points;
  return (
    <div className="relative pl-6">
      <span className="absolute left-0 top-5 z-10 h-[0.6rem] w-[0.6rem] rounded-full border-2 border-background bg-primary shadow-sm" aria-hidden="true" />
      <Card interactive className="p-4 sm:p-5">
        <Link to={`/research/briefs/${brief.id}`} className="block">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge className="bg-accent text-accent-foreground">{brief.brief_type}</Badge>
            <span>{label}</span>
            {brief.item_published_at && <span>{formatDate(brief.item_published_at)}</span>}
            <span className="ml-auto">Filed {formatDate(brief.created_at)}</span>
          </div>
          <h3 className="font-serif text-xl font-semibold leading-snug tracking-tight sm:text-2xl">{brief.title}</h3>
          <p className="mt-2 max-w-prose text-base leading-7">{brief.summary}</p>
          {points.length > 0 && (
            <ul className="mt-3 max-w-prose list-disc space-y-1 pl-4 text-sm leading-6 text-muted-foreground marker:text-primary">
              {points.slice(0, 5).map((point, index) => <li key={index}>{point}</li>)}
            </ul>
          )}
        </Link>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 border-t text-sm">
          <Link to={`/research/briefs/${brief.id}`} className="inline-flex min-h-11 items-center gap-1 font-medium text-primary hover:underline">
            Read brief <ChevronRight className="h-4 w-4" />
          </Link>
          {brief.source_url && (
            <a href={brief.source_url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1 text-muted-foreground hover:underline">
              Original source <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </Card>
    </div>
  );
}

function ResearchSetup({
  topic,
  coverage,
  agents,
  onChanged,
}: {
  topic: string;
  coverage: Awaited<ReturnType<typeof api.listResearchCoverage>>;
  agents: ResearchAgent[];
  onChanged: () => Promise<void>;
}) {
  const [, setSearchParams] = useSearchParams();
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState<"name" | "ticker">("name");
  const [agentName, setAgentName] = useState(topic);
  const [agentPrompt, setAgentPrompt] = useState("");
  const [agentKind, setAgentKind] = useState<"theme" | "custom">("theme");
  useEffect(() => { setAgentName(topic); }, [topic]);

  const addCoverage = useMutation({
    mutationFn: () => api.addResearchCoverage(label.trim(), kind),
    onSuccess: () => { setLabel(""); return onChanged(); },
  });
  const removeCoverage = useMutation({ mutationFn: api.deleteResearchCoverage, onSuccess: onChanged });
  const addAgent = useMutation({
    mutationFn: ({ agent }: { agent: Parameters<typeof api.addResearchAgent>[0]; topic: string }) => api.addResearchAgent(agent),
    onSuccess: () => { setAgentName(""); setAgentPrompt(""); return onChanged(); },
  });
  // Consume the submitted prefill without changing the current view if the
  // user has already returned to the feed while the request was running.
  useEffect(() => {
    if (!topic || !addAgent.isSuccess || addAgent.variables.topic !== topic) return;
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete("topic");
      return next;
    }, { replace: true });
  }, [topic, addAgent.isSuccess, addAgent.variables, setSearchParams]);
  const updateAgent = useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) => api.updateResearchAgent(id, { enabled }),
    onSuccess: onChanged,
  });
  const removeAgent = useMutation({ mutationFn: api.deleteResearchAgent, onSuccess: onChanged });
  const agentBusy = addAgent.isPending || updateAgent.isPending || removeAgent.isPending;
  const nameValid = agentName.trim().length >= 2 && agentName.length <= 120;

  return (
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <Card className="min-w-0 p-4 sm:p-5">
        <SectionHeader title="Track a topic" subtitle="Use a short name and optional keywords to match new summaries." />
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault();
          if (!nameValid || agentBusy) return;
          addAgent.mutate({
            topic,
            agent: { name: agentName.trim(), prompt: agentPrompt.trim() || agentName.trim(), kind: agentKind },
          });
        }}>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input className="h-11 min-w-0 text-base" minLength={2} maxLength={120} value={agentName} disabled={addAgent.isPending} onChange={(event) => { setAgentName(event.target.value); addAgent.reset(); }} placeholder="e.g. Data center power" aria-label="Agent name" />
            <Select value={agentKind} disabled={addAgent.isPending} onChange={(event) => setAgentKind(event.target.value as "theme" | "custom")} className="h-11 sm:w-28 sm:shrink-0" aria-label="Agent type">
              <option value="theme">Theme</option><option value="custom">Custom</option>
            </Select>
          </div>
          {agentName && !nameValid && <p className="text-sm text-danger">Use 2 to 120 characters for your topic.</p>}
          <Input className="h-11 text-base" maxLength={120} value={agentPrompt} disabled={addAgent.isPending} onChange={(event) => setAgentPrompt(event.target.value)} placeholder="More keywords (optional)" aria-label="Agent prompt" />
          <Button className="h-11 shrink-0 whitespace-nowrap" type="submit" disabled={agentBusy || !nameValid}>
            {addAgent.isPending ? <Spinner /> : <Plus className="h-4 w-4" />} Create agent
          </Button>
          {addAgent.isSuccess && <p role="status" className="text-sm text-success">Now tracking “{addAgent.data.name}”. Run research to check for matches now.</p>}
          {addAgent.isError && <p role="alert" className="text-sm text-danger">{addAgent.error.message}</p>}
        </form>
        {agents.length > 0 && (
          <div className="mt-5 divide-y border-t">
            {agents.map((agent) => (
              <div key={agent.id} role="group" aria-label={agent.name} className="flex items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{agent.name}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {agent.kind === "theme" ? "Theme" : "Custom"}{agent.prompt !== agent.name && ` · ${agent.prompt}`}
                  </p>
                </div>
                <Switch checked={agent.enabled} disabled={agentBusy} onCheckedChange={(enabled) => {
                  addAgent.reset();
                  removeAgent.reset();
                  updateAgent.mutate({ id: agent.id, enabled });
                }} label={agent.enabled ? "On" : "Off"} className="min-h-11 shrink-0 text-xs" />
                <Button size="icon" variant="ghost" className="h-11 w-11 shrink-0" disabled={agentBusy} onClick={() => {
                  if (!window.confirm(`Delete “${agent.name}” and its existing briefs? To keep them, turn the agent off instead.`)) return;
                  addAgent.reset();
                  updateAgent.reset();
                  removeAgent.mutate(agent.id);
                }} title={`Delete ${agent.name}`} aria-label={`Delete ${agent.name}`}><Trash2 className="h-4 w-4 text-danger" /></Button>
              </div>
            ))}
          </div>
        )}
        {(updateAgent.error || removeAgent.error) && <p role="alert" className="text-sm text-danger">{updateAgent.error?.message || removeAgent.error?.message}</p>}
      </Card>

      <Card className="min-w-0 p-4 sm:p-5">
        <SectionHeader title="Names and tickers" subtitle="Track a person or company. Select a saved name to see its mentions." />
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => {
          event.preventDefault();
          if (label.trim() && !addCoverage.isPending && !removeCoverage.isPending) addCoverage.mutate();
        }}>
          <Input className="h-11 min-w-0 text-base" maxLength={120} value={label} disabled={addCoverage.isPending} onChange={(event) => { setLabel(event.target.value); addCoverage.reset(); }} placeholder="e.g. NVIDIA or NVDA" aria-label="Name or ticker" />
          <Select value={kind} disabled={addCoverage.isPending} onChange={(event) => setKind(event.target.value as "name" | "ticker")} className="h-11 sm:w-28 sm:shrink-0" aria-label="Coverage type">
            <option value="name">Name</option><option value="ticker">Ticker</option>
          </Select>
          <Button className="h-11 shrink-0 whitespace-nowrap" type="submit" disabled={addCoverage.isPending || removeCoverage.isPending || !label.trim()}>
            {addCoverage.isPending ? <Spinner /> : <Plus className="h-4 w-4" />} Add
          </Button>
        </form>
        {addCoverage.isSuccess && <p role="status" className="mt-3 text-sm text-success">Tracking “{addCoverage.data.label}”.</p>}
        {addCoverage.isError && <p role="alert" className="mt-3 text-sm text-danger">{addCoverage.error.message}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {coverage.map((entry) => (
            <span key={entry.id} className="inline-flex max-w-full items-center rounded-md border text-sm">
              <Link to={`/dossiers/${encodeURIComponent(entry.label)}`} className="min-w-0 p-3 hover:text-primary hover:underline">{entry.label}</Link>
              <button type="button" className="grid h-11 w-11 shrink-0 place-items-center text-muted-foreground hover:bg-accent hover:text-danger" disabled={removeCoverage.isPending || addCoverage.isPending} onClick={() => {
                if (!window.confirm(`Remove “${entry.label}” and its existing briefs?`)) return;
                addCoverage.reset();
                removeCoverage.mutate(entry.id);
              }} aria-label={`Remove ${entry.label}`} title={`Remove ${entry.label}`}>
                <Trash2 className="h-4 w-4" />
              </button>
            </span>
          ))}
        </div>
        {removeCoverage.isError && <p role="alert" className="text-sm text-danger">{removeCoverage.error.message}</p>}
      </Card>
    </div>
  );
}
