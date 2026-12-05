// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

#nullable disable

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using JetBrains.Annotations;
using osu.Framework.Allocation;
using osu.Framework.Bindables;
using osu.Framework.Graphics;
using osu.Framework.Graphics.Containers;
using osu.Game.Online.Chat;
using osuTK.Graphics;

namespace osu.Game.Overlays.Chat
{
    public partial class DrawableChannel : Container
    {
        public readonly Channel Channel;
        protected FillFlowContainer ChatLineFlow;
        private ChannelScrollContainer scroll;

        private bool scrollbarVisible = true;

        public bool ScrollbarVisible
        {
            set
            {
                if (scrollbarVisible == value) return;

                scrollbarVisible = value;
                scroll?.ScrollbarVisible = value;
            }
        }

        public DrawableChannel(Channel channel)
        {
            Channel = channel;
            RelativeSizeAxes = Axes.Both;
        }

        private Bindable<Message> highlightedMessage;
        private readonly Queue<Message> pendingMessages = new Queue<Message>();
        private bool pendingScrollToEnd;

        [BackgroundDependencyLoader]
        private void load()
        {
            Child = scroll = new ChannelScrollContainer
            {
                ScrollbarVisible = scrollbarVisible,
                RelativeSizeAxes = Axes.Both,
                // Some chat lines have effects that slightly protrude to the bottom,
                // which we do not want to mask away, hence the padding.
                Padding = new MarginPadding { Bottom = 5 },
                Child = ChatLineFlow = new FillFlowContainer
                {
                    Padding = new MarginPadding { Left = 3, Right = 10 },
                    RelativeSizeAxes = Axes.X,
                    AutoSizeAxes = Axes.Y,
                    Direction = FillDirection.Vertical,
                }
            };

            newMessagesArrived(Channel.Messages);

            Channel.NewMessagesArrived += newMessagesArrived;
            Channel.MessageRemoved += messageRemoved;
            Channel.PendingMessageResolved += pendingMessageResolved;
        }

        protected override void LoadComplete()
        {
            base.LoadComplete();

            highlightedMessage = Channel.HighlightedMessage.GetBoundCopy();
            highlightedMessage.BindValueChanged(_ => processMessageHighlighting(), true);
        }

        /// <summary>
        /// Processes any pending message in <see cref="highlightedMessage"/>.
        /// </summary>
        // ScheduleAfterChildren is for ensuring the scroll flow has updated with any new chat lines.
        private void processMessageHighlighting() => SchedulerAfterChildren.AddOnce(() =>
        {
            if (highlightedMessage.Value == null)
                return;

            var chatLine = chatLines.FirstOrDefault(c => c.Message.Equals(highlightedMessage.Value));
            if (chatLine == null)
                return;

            double center = scroll.GetChildPosInContent(chatLine, chatLine.DrawSize / 2) - scroll.DisplayableContent / 2;
            scroll.ScrollTo(Math.Clamp(center, 0, scroll.ScrollableExtent));
            chatLine.Highlight();

            highlightedMessage.Value = null;
        });

        protected override void Dispose(bool isDisposing)
        {
            base.Dispose(isDisposing);

            Channel.NewMessagesArrived -= newMessagesArrived;
            Channel.MessageRemoved -= messageRemoved;
            Channel.PendingMessageResolved -= pendingMessageResolved;
        }

        [CanBeNull]
        protected virtual ChatLine CreateChatLine(Message m) => new ChatLine(m);

        protected virtual DaySeparator CreateDaySeparator(DateTimeOffset time) => new DaySeparator(time);

        protected override void Update()
        {
            base.Update();

            if (pendingMessages.Count > 0)
                drainPendingMessages(6);
        }

        private void drainPendingMessages(int maxCount)
        {
            ChatLine lastLine = chatLines.LastOrDefault();
            Message lastMessage = lastLine?.Message;

            int added = 0;
            while (added < maxCount && pendingMessages.Count > 0)
            {
                var message = pendingMessages.Dequeue();
                addDaySeparatorIfRequired(lastMessage, message);

                ChatLine line = CreateChatLine(message);
                if (line == null)
                    continue;

                long minutes = line.Message.Timestamp.ToUnixTimeSeconds() / 60;
                long? lastMinutes = lastLine?.Message.Timestamp.ToUnixTimeSeconds() / 60;

                line.AlternatingBackground = lastLine?.AlternatingBackground == false;
                line.RequiresTimestamp = minutes != lastMinutes;

                ChatLineFlow.Add(line);

                lastMessage = message;
                lastLine = line;
                added++;
            }

            if (pendingMessages.Count == 0)
                finishMessageBatch();
        }

        private void finishMessageBatch()
        {
            var staleMessages = chatLines.Where(c => c.LifetimeEnd == double.MaxValue).ToArray();

            int count = staleMessages.Length - Channel.MAX_HISTORY;

            if (count > 0)
            {
                for (int i = 0; i < count; i++)
                    expireAndAdjustScroll(staleMessages[i]);

                removeAdjacentDaySeparators();
            }

            // due to the scroll adjusts from old messages removal above, a scroll-to-end must be enforced,
            // to avoid making the container think the user has scrolled back up and unwantedly disable auto-scrolling.
            if (pendingScrollToEnd)
            {
                pendingScrollToEnd = false;
                scroll.ScrollToEnd();
            }

            processMessageHighlighting();
        }

        private void newMessagesArrived(IEnumerable<Message> newMessages) => Schedule(() =>
        {
            var incoming = newMessages as IList<Message> ?? newMessages.ToList();
            if (incoming.Count == 0)
                return;

            long? maxExistingId = chatLines.Max(c => c.Message.Id);
            if (pendingMessages.Count > 0)
            {
                long? maxPendingId = pendingMessages.Max(m => m.Id);
                if (maxExistingId == null || (maxPendingId != null && maxPendingId > maxExistingId))
                    maxExistingId = maxPendingId;
            }

            if (incoming.Min(m => m.Id) < maxExistingId)
            {
                // there is a case (on initial population) that we may receive past messages and need to reorder.
                // easiest way is to just combine messages and recreate drawables (less worrying about day separators etc.)
                incoming = incoming.Concat(chatLines.Select(c => c.Message)).Concat(pendingMessages).OrderBy(m => m.Id).ToList();
                pendingMessages.Clear();
                ChatLineFlow.Clear();
            }

            // Add up to last Channel.MAX_HISTORY messages
            var displayMessages = incoming.Skip(Math.Max(0, incoming.Count - Channel.MAX_HISTORY));

            if (incoming.Any(m => m is LocalMessage))
                pendingScrollToEnd = true;

            foreach (var message in displayMessages)
                pendingMessages.Enqueue(message);

            if (OperatingSystem.IsBrowser() && pendingMessages.Count > 8)
                drainPendingMessages(6);
            else
                drainPendingMessages(int.MaxValue);
        });

        private void pendingMessageResolved(Message existing, Message updated) => Schedule(() =>
        {
            if (pendingMessages.Count > 0)
            {
                int n = pendingMessages.Count;
                for (int i = 0; i < n; i++)
                {
                    var m = pendingMessages.Dequeue();
                    pendingMessages.Enqueue(ReferenceEquals(m, existing) ? updated : m);
                }
            }

            var found = chatLines.LastOrDefault(c => c.Message == existing);

            if (found != null)
            {
                Trace.Assert(updated.Id.HasValue, "An updated message was returned with no ID.");

                ChatLineFlow.Remove(found, false);
                found.Message = updated;

                addDaySeparatorIfRequired(chatLines.LastOrDefault()?.Message, updated);
                ChatLineFlow.Add(found);
            }
        });

        private void addDaySeparatorIfRequired(Message lastMessage, Message message)
        {
            if (lastMessage == null || lastMessage.Timestamp.ToLocalTime().Date != message.Timestamp.ToLocalTime().Date)
            {
                // A day separator is displayed even if no messages are in the channel.
                // If there are no messages after it, the simplest way to ensure it is fresh is to remove it
                // and add a new one instead.
                if (ChatLineFlow.LastOrDefault() is DaySeparator ds)
                    ChatLineFlow.Remove(ds, true);

                ChatLineFlow.Add(CreateDaySeparator(message.Timestamp));

                removeAdjacentDaySeparators();
            }
        }

        private void removeAdjacentDaySeparators()
        {
            // remove all adjacent day separators after stale message removal
            for (int i = 0; i < ChatLineFlow.Count - 1; i++)
            {
                if (!(ChatLineFlow[i] is DaySeparator)) break;
                if (!(ChatLineFlow[i + 1] is DaySeparator)) break;

                expireAndAdjustScroll(ChatLineFlow[i]);
            }
        }

        private void expireAndAdjustScroll(Drawable d)
        {
            scroll.OffsetScrollPosition(-d.DrawHeight);
            d.Expire();
        }

        private void messageRemoved(Message removed) => Schedule(() =>
        {
            const double fade_time = 600;

            if (pendingMessages.Count > 0)
            {
                int n = pendingMessages.Count;
                for (int i = 0; i < n; i++)
                {
                    var m = pendingMessages.Dequeue();
                    if (!ReferenceEquals(m, removed))
                        pendingMessages.Enqueue(m);
                }
            }

            ChatLine removedLine = chatLines.FirstOrDefault(c => c.Message == removed);

            if (removedLine == null)
                return;

            removedLine.FadeColour(Color4.Red, 400).FadeOut(fade_time).Expire();

            // Resolve new colours and timestamps resulting from the removal.
            this.Delay(fade_time).Schedule(() =>
            {
                ChatLine lastLine = null;

                // Preserve the colours of most-recent messages while updating the ones upwards in the list.
                foreach (var line in chatLines.Reverse().Except([removedLine]))
                {
                    if (lastLine != null)
                        line.AlternatingBackground = !lastLine.AlternatingBackground;

                    lastLine = line;
                }

                lastLine = null;

                // Timestamps may migrate to more recent messages.
                foreach (var line in chatLines.Except([removedLine]))
                {
                    long minutes = line.Message.Timestamp.ToUnixTimeSeconds() / 60;
                    long? lastMinutes = lastLine?.Message.Timestamp.ToUnixTimeSeconds() / 60;
                    line.RequiresTimestamp = minutes != lastMinutes;

                    lastLine = line;
                }
            });
        });

        private IEnumerable<ChatLine> chatLines => ChatLineFlow.Children.OfType<ChatLine>();
    }
}
