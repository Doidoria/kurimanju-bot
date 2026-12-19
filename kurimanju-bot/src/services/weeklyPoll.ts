import { PermissionFlagsBits, type Client, type Guild, type MessageCreateOptions } from 'discord.js';
import {
  SEND_WINDOW_MINUTES,
  addDays,
  dueDate,
  formatKoreanShortDate,
  seoulDateString,
  seoulMinutesOfDay,
  timeToMinutes,
  weekdayOf,
} from '../lib/time';
import { noticeAllowedMentions } from './dailyNotice';
import { getGuildSettings, updateGuildSettings } from './guildSettings';
import { POLL_QUESTION_MAX, type GuildSettings } from './settingsSchema';

/**
 * 주간 투표
 * - 20초마다 메모리 설정만 확인 (Firestore 읽기 0)
 * - 지정 요일·시각(KST)부터 5분 안에만 전송 → 봇이 꺼져 있었으면 그 주는 건너뜀
 * - 보낸 날짜(lastSentDate)를 전송 직전에 저장 → 재시작해도 중복 없음
 * - 비용: 서버당 주 1회 쓰기 1 + 리스너 읽기 1
 */

const CHECK_INTERVAL_MS = 20_000;
const TEST_DURATION_HOURS = 1;

type PollSettings = GuildSettings['weeklyPoll'];

let timer: NodeJS.Timeout | null = null;
/** 설정 문서 반영 전 중복 전송을 막는 메모리 기록 (guildId → "날짜 시각") — 요일·시각을 바꾸면 같은 날 다시 보낼 수 있음 */
const sentKeys = new Map<string, string>();

function sentKey(date: string, time: string): string {
  return `${date} ${time}`;
}
const sending = new Set<string>();

/** {date}, {date+N} → 기준일(+N일)을 "11.21 (토)"로 */
export function renderPollDate(template: string, baseDate: string): string {
  return template.replace(/\{date(?:\+(\d{1,2}))?\}/g, (_, offset: string | undefined) =>
    formatKoreanShortDate(addDays(baseDate, offset ? Number(offset) : 0)),
  );
}

export function renderPollQuestion(poll: PollSettings, baseDate: string): string {
  return renderPollDate(poll.question, baseDate).slice(0, POLL_QUESTION_MAX);
}

export function renderPollMessage(poll: PollSettings, baseDate: string, channelId: string): string {
  return renderPollDate(poll.message, baseDate).replace(/\{channel\}/g, `<#${channelId}>`);
}

/** 다음에 올라갈 날짜 (오늘 시각이 아직 안 지났으면 오늘) */
export function nextPollDate(poll: PollSettings, now: Date = new Date()): string {
  const today = seoulDateString(now);
  const diff = (poll.dayOfWeek - weekdayOf(today) + 7) % 7;
  if (diff === 0 && seoulMinutesOfDay(now) >= timeToMinutes(poll.time) + SEND_WINDOW_MINUTES) {
    return addDays(today, 7);
  }
  return addDays(today, diff);
}

export function buildPollPayload(
  poll: PollSettings,
  baseDate: string,
  channelId: string,
  options: { test: boolean },
): MessageCreateOptions {
  const message = renderPollMessage(poll, baseDate, channelId);
  return {
    ...(message.length > 0 ? { content: message } : {}),
    poll: {
      question: { text: renderPollQuestion(poll, baseDate) },
      answers: poll.answers.map((text) => ({ text })),
      duration: options.test ? TEST_DURATION_HOURS : poll.durationHours,
      allowMultiselect: poll.allowMultiselect,
    },
    // 테스트는 멘션 알림 없이
    allowedMentions: options.test ? { parse: [] } : noticeAllowedMentions(message),
  };
}

export type SendPollResult = { ok: true } | { ok: false; reason: string };

/** 투표 채널에 전송. test면 1시간짜리 + 멘션 없음 + 전송 기록 안 남김 */
export async function sendWeeklyPoll(
  guild: Guild,
  baseDate: string,
  options: { test: boolean },
): Promise<SendPollResult> {
  const { weeklyPoll } = getGuildSettings(guild.id);
  if (!weeklyPoll.channelId) return { ok: false, reason: '투표 채널이 지정되지 않았어요.' };

  const channel = guild.channels.cache.get(weeklyPoll.channelId);
  if (!channel?.isSendable() || channel.isThread() || channel.isVoiceBased()) {
    return { ok: false, reason: '투표 채널을 찾을 수 없거나 텍스트 채널이 아니에요.' };
  }

  const me = guild.members.me;
  const perms = me ? channel.permissionsFor(me) : null;
  if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
    return { ok: false, reason: `#${channel.name}에 메시지 보내기 권한이 없어요.` };
  }
  if (!perms.has(PermissionFlagsBits.SendPolls)) {
    return { ok: false, reason: `#${channel.name}에 투표 만들기 권한이 없어요.` };
  }
  if (!options.test && /@(everyone|here)/.test(weeklyPoll.message) && !perms.has(PermissionFlagsBits.MentionEveryone)) {
    console.warn(`[poll] #${channel.name}: @everyone 멘션 권한 없음 → 알림 없이 글자로만 표시됨`);
  }

  if (!options.test) {
    sentKeys.set(guild.id, sentKey(baseDate, weeklyPoll.time));
    await updateGuildSettings(guild.id, { weeklyPoll: { lastSentDate: baseDate } });
  }

  await channel.send(buildPollPayload(weeklyPoll, baseDate, channel.id, options));
  console.log(`[poll] ${guild.name} #${channel.name} 투표 전송 (${baseDate}${options.test ? ', 테스트' : ''})`);
  return { ok: true };
}

function tick(client: Client): void {
  const now = new Date();

  for (const guild of client.guilds.cache.values()) {
    const { weeklyPoll } = getGuildSettings(guild.id);
    if (!weeklyPoll.enabled || !weeklyPoll.channelId) continue;

    const date = dueDate(weeklyPoll.time, now);
    if (!date || weekdayOf(date) !== weeklyPoll.dayOfWeek) continue;
    if (weeklyPoll.lastSentDate === date || sentKeys.get(guild.id) === sentKey(date, weeklyPoll.time)) continue;
    if (sending.has(guild.id)) continue;

    sending.add(guild.id);
    sendWeeklyPoll(guild, date, { test: false })
      .then((result) => {
        if (!result.ok) console.warn(`[poll] ${guild.name}: ${result.reason}`);
      })
      .catch((error: unknown) => console.error(`[poll] ${guild.id} 전송 실패`, error))
      .finally(() => sending.delete(guild.id));
  }
}

export function startWeeklyPollScheduler(client: Client): void {
  if (timer) return;
  timer = setInterval(() => tick(client), CHECK_INTERVAL_MS);
  tick(client);
}

export function stopWeeklyPollScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
