"use client";

import { useMemo, useState } from "react";

import { AskMatchPanel } from "@/components/AskMatchPanel";
import { AuthPrompt } from "@/components/AuthPrompt";
import { BallFeed } from "@/components/BallFeed";
import { ChatPanel } from "@/components/ChatPanel";
import { CurrentOverStrip } from "@/components/CurrentOverStrip";
import { Leaderboard } from "@/components/Leaderboard";
import { MatchHeader } from "@/components/MatchHeader";
import { MatchErrorState, MatchLoadingSkeleton } from "@/components/MatchStates";
import { PredictionHistory } from "@/components/PredictionHistory";
import { PredictionPanel } from "@/components/PredictionPanel";
import { Scoreboard } from "@/components/Scoreboard";
import { useAskMatch } from "@/hooks/useAskMatch";
import { useAuth } from "@/hooks/useAuth";
import { useChat } from "@/hooks/useChat";
import { useLiveMatch } from "@/hooks/useLiveMatch";
import { usePredictions } from "@/hooks/usePredictions";
import { DEMO_MATCH_ID } from "@/lib/config";

interface LiveMatchCentreProps {
  matchId?: string;
}

export function LiveMatchCentre({
  matchId = DEMO_MATCH_ID,
}: LiveMatchCentreProps) {
  const auth = useAuth();
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMessage, setAuthMessage] = useState<string | undefined>(undefined);

  const predictionsState = usePredictions({
    matchId,
    token: auth.token,
    onUnauthorized: auth.invalidateSession,
  });

  const chatState = useChat({
    matchId,
    token: auth.token,
    onUnauthorized: auth.invalidateSession,
  });

  const askState = useAskMatch(matchId);

  const {
    handlePredictionLocked,
    handlePredictionScored,
    handleLeaderboardUpdated,
    handleReconnected: handlePredictionsReconnected,
  } = predictionsState;
  const {
    handleWsChatMessage,
    handleReconnected: handleChatReconnected,
  } = chatState;

  const wsCallbacks = useMemo(
    () => ({
      onPredictionLocked: handlePredictionLocked,
      onPredictionScored: handlePredictionScored,
      onLeaderboardUpdated: handleLeaderboardUpdated,
      onChatMessage: handleWsChatMessage,
      onReconnected: () => {
        handlePredictionsReconnected();
        handleChatReconnected();
      },
    }),
    [
      handleChatReconnected,
      handleLeaderboardUpdated,
      handlePredictionLocked,
      handlePredictionScored,
      handlePredictionsReconnected,
      handleWsChatMessage,
    ]
  );

  const {
    match,
    ballsAsc,
    connectionState,
    isLoading,
    error,
    lastSeq,
    lastLiveSeq,
    reconnectAttempt,
    gapRecoveries,
    retryLoad,
    reconnectNow,
  } = useLiveMatch(matchId, wsCallbacks);

  const openAuthPrompt = (message?: string) => {
    setAuthMessage(message);
    setAuthModalOpen(true);
  };

  if (isLoading) {
    return <MatchLoadingSkeleton />;
  }

  if (error || !match) {
    return (
      <MatchErrorState
        message={error ?? "Match data is currently unavailable."}
        onRetry={retryLoad}
      />
    );
  }

  const latestBall = ballsAsc.length > 0 ? ballsAsc[ballsAsc.length - 1] : null;
  const showDisconnectedBanner =
    connectionState === "reconnecting" || connectionState === "disconnected";

  return (
    <div className="flex min-h-screen flex-col bg-[#0d1117]">
      <MatchHeader
        match={match}
        connectionState={connectionState}
        reconnectAttempt={reconnectAttempt}
        onReconnect={reconnectNow}
        user={auth.user}
        isAuthHydrated={auth.isHydrated}
        onSignInClick={() => openAuthPrompt()}
        onSignOut={auth.logout}
      />

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-4 sm:px-6 sm:py-6">
        {auth.sessionNotice && !auth.isAuthenticated && (
          <div
            role="status"
            className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-500/35 bg-blue-500/10 px-4 py-2.5 text-xs text-blue-200 sm:text-sm"
          >
            <span>{auth.sessionNotice}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => openAuthPrompt(auth.sessionNotice ?? undefined)}
                className="rounded-md border border-blue-400/40 bg-blue-500/20 px-2.5 py-1 text-xs font-semibold text-blue-100 transition hover:bg-blue-500/30 cursor-pointer"
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={auth.clearSessionNotice}
                aria-label="Dismiss session notice"
                className="rounded-md px-1.5 py-1 text-xs text-blue-200/75 hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>
          </div>
        )}
        {showDisconnectedBanner && (
          <div
            role="status"
            className={`mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs sm:text-sm ${
              connectionState === "reconnecting"
                ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                : "border-red-500/35 bg-red-500/10 text-red-200"
            }`}
          >
            <span>
              {connectionState === "reconnecting"
                ? `Live stream interrupted — reconnecting from seq ${lastSeq} (attempt ${reconnectAttempt})…`
                : "Live stream disconnected. Displaying last synced scoreboard state."}
            </span>
            <button
              type="button"
              onClick={reconnectNow}
              className="rounded-md border border-current/30 px-2.5 py-1 text-xs font-semibold transition hover:bg-white/10 cursor-pointer"
            >
              Reconnect
            </button>
          </div>
        )}

        {/* Responsive layout (single mount per component via display:contents on mobile):
            Mobile (<lg): Scoreboard -> Predictions -> Current Over & Ball Feed -> Ask the Match -> Fan Chat -> Leaderboard -> Prediction History
            Desktop (lg+): Left 8-col (Scoreboard, Over, Ball Feed, Ask) | Right 4-col (Predictions, Leaderboard, Chat) | Full-width History */}
        <div className="flex flex-col gap-4 sm:gap-5 lg:grid lg:grid-cols-12 lg:items-start">
          <div className="contents lg:col-span-8 lg:flex lg:flex-col lg:gap-5">
            <div className="order-1">
              <Scoreboard
                match={match}
                latestBall={latestBall}
                lastLiveSeq={lastLiveSeq}
              />
            </div>

            <div className="order-3 space-y-4 sm:space-y-5">
              <CurrentOverStrip match={match} ballsAsc={ballsAsc} />
              <BallFeed ballsAsc={ballsAsc} lastLiveSeq={lastLiveSeq} />
            </div>

            <div className="order-4">
              <AskMatchPanel
                entries={askState.entries}
                isAsking={askState.isAsking}
                validationError={askState.validationError}
                onAsk={askState.ask}
                onClearValidationError={askState.clearValidationError}
                onClearHistory={askState.clearHistory}
              />
            </div>
          </div>

          <div className="contents lg:col-span-4 lg:flex lg:flex-col lg:gap-5">
            <div className="order-2">
              <PredictionPanel
                match={match}
                ballsAsc={ballsAsc}
                predictions={predictionsState.predictions}
                isAuthenticated={auth.isAuthenticated}
                isSubmitting={predictionsState.isSubmitting}
                lastScoredNotice={predictionsState.lastScoredNotice}
                onSubmit={predictionsState.submit}
                onRequireAuth={openAuthPrompt}
              />
            </div>

            <div className="order-6 lg:order-2">
              <Leaderboard
                entries={predictionsState.leaderboard}
                currentUserId={auth.user?.id ?? null}
                isLoading={predictionsState.leaderboardLoading}
                error={predictionsState.leaderboardError}
                onRetry={() => void predictionsState.refreshLeaderboard()}
              />
            </div>

            <div className="order-5 lg:order-3">
              <ChatPanel
                messages={chatState.messages}
                currentUserId={auth.user?.id ?? null}
                isAuthenticated={auth.isAuthenticated}
                isLoading={chatState.isLoading}
                isSending={chatState.isSending}
                loadError={chatState.loadError}
                sendError={chatState.sendError}
                connectionState={connectionState}
                onSend={chatState.send}
                onClearSendError={chatState.clearSendError}
                onRetry={() => void chatState.refreshHistory()}
                onRequireAuth={openAuthPrompt}
              />
            </div>
          </div>

          <div className="order-7 lg:col-span-12">
            <PredictionHistory
              predictions={predictionsState.predictions}
              isAuthenticated={auth.isAuthenticated}
              isLoading={predictionsState.predictionsLoading}
              error={predictionsState.predictionsError}
              onRequireAuth={openAuthPrompt}
              onRetry={() => void predictionsState.refreshPredictions()}
            />
          </div>
        </div>
      </main>

      <footer className="border-t border-[#263041]/70 bg-[#0f141c] px-4 py-3 text-[11px] text-[#6d7b8f] sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
          <span>Krikbuzz Live · Match Centre, Predictions, Ask & Fan Chat</span>
          <span className="font-mono tabular-nums">
            seq #{lastSeq}
            {gapRecoveries > 0 ? ` · recovered ${gapRecoveries} gap(s)` : ""}
            {" · "}
            {connectionState}
          </span>
        </div>
      </footer>

      <AuthPrompt
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onLogin={auth.login}
        onSignup={auth.signup}
        contextMessage={authMessage}
      />
    </div>
  );
}
