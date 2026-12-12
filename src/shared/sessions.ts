import { Schema } from "effect";
import { AgentKind, SessionScope } from "./agents.ts";

export const AgentSession = Schema.Struct({
  id: Schema.String,
  handle: Schema.String,
  scope: SessionScope,
  scopeKey: Schema.String,
  provider: AgentKind,
  model: Schema.String,
  externalSessionId: Schema.NullOr(Schema.String),
  summary: Schema.String,
  turns: Schema.Number,
  lastPostId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type AgentSession = typeof AgentSession.Type;

export const SessionTurn = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  postId: Schema.NullOr(Schema.String),
  role: Schema.Literals(["user", "assistant", "system"]),
  content: Schema.String,
  createdAt: Schema.String,
});
export type SessionTurn = typeof SessionTurn.Type;

export const SessionDetail = Schema.Struct({
  session: AgentSession,
  turns: Schema.Array(SessionTurn),
});
export type SessionDetail = typeof SessionDetail.Type;

export const SessionsList = Schema.Struct({
  sessions: Schema.Array(AgentSession),
});
export type SessionsList = typeof SessionsList.Type;

export const AgentNote = Schema.Struct({
  handle: Schema.String,
  notes: Schema.String,
  updatedAt: Schema.String,
});
export type AgentNote = typeof AgentNote.Type;

export const AgentNotesList = Schema.Struct({
  notes: Schema.Array(AgentNote),
});
export type AgentNotesList = typeof AgentNotesList.Type;
