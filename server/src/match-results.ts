import type { LobbyMember, MatchEndReason, ResultRow } from "@rulebreak/shared";

// Slot only establishes a stable display order within ties, never a tie-break.
export function rankPlayers(members: ReadonlyMap<string, LobbyMember>, reason?: MatchEndReason): ResultRow[] {
  const ordered = [...members].sort(([, a], [, b]) => b.scoreHalf - a.scoreHalf || a.slot - b.slot);
  let rank = 0;
  return ordered.map(([playerId, member], index) => {
    if (index === 0 || member.scoreHalf !== ordered[index - 1][1].scoreHalf) rank = index + 1;
    return { playerId, nickname: member.nickname, rank, kills: member.kills, deaths: member.deaths,
      scoreHalf: member.scoreHalf, winner: reason === "time_limit" && rank === 1 };
  });
}
