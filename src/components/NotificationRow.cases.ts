import { Html } from "@effect/ui/html";
import { Case } from "@effect/ui/testing";
import { Schema } from "effect";

import { Notification } from "../domain/Feed.ts";
import { FIXTURE_NOW, notifications } from "../fixtures/feed.ts";
import { NotificationRow } from "./NotificationRow.ts";

const NotificationRowDemo = Html.component({
  name: "NotificationRow",
  props: Schema.Struct({ notification: Notification, unread: Schema.Boolean }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.div.class("mx-auto max-w-[600px] border-x border-border bg-background").children(
      NotificationRow(h, { notification: h.props.notification, now: FIXTURE_NOW, unread: h.props.unread }),
    ),
});

const [mention, reply, readReply] = notifications as readonly [Notification, Notification, Notification];

export const NotificationRowCases = Case.make(NotificationRowDemo, {
  unreadMention: { props: { notification: mention, unread: true } },
  unreadReply: { props: { notification: reply, unread: true } },
  read: { props: { notification: readReply, unread: false } },
});
