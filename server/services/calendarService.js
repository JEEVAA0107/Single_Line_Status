/**
 * Google Calendar Integration Service (Read-Only API v3 via API Key)
 * Fetches both Public India Holidays (Pongal, Diwali, Christmas, etc.)
 * and the configured personal/work GOOGLE_CALENDAR_ID from .env.
 */

const INDIAN_HOLIDAYS_CALENDAR_ID = 'en.indian#holiday@group.v.calendar.google.com';
const calendarCache = new Map();
const CALENDAR_CACHE_TTL_MS = 60 * 1000;

function getCalendarConfig() {
  const apiKey = (process.env.GOOGLE_CALENDAR_API_KEY || '').trim();
  const calendarId = (process.env.GOOGLE_CALENDAR_ID || '').trim();
  const holidayCalendarId = (process.env.GOOGLE_HOLIDAY_CALENDAR_ID || INDIAN_HOLIDAYS_CALENDAR_ID).trim();
  return {
    apiKey,
    calendarId,
    holidayCalendarId,
    configured: Boolean(apiKey && (calendarId || holidayCalendarId))
  };
}

function normalizeEvent(ev, source, calendarLabel) {
  const startRaw = ev.start?.dateTime || ev.start?.date || '';
  const endRaw = ev.end?.dateTime || ev.end?.date || '';
  const isAllDay = Boolean(ev.start?.date && !ev.start?.dateTime);
  const dateKey = startRaw ? startRaw.slice(0, 10) : '';

  return {
    id: ev.id || '',
    summary: ev.summary || '(Untitled Event)',
    description: ev.description || '',
    location: ev.location || '',
    start: startRaw,
    end: endRaw,
    dateKey,
    isAllDay,
    htmlLink: ev.htmlLink || '',
    status: ev.status || 'confirmed',
    source,
    calendarLabel
  };
}

async function fetchSingleCalendar({ calendarId, apiKey, tMin, tMax, source, labelFallback }) {
  if (!calendarId || !apiKey) {
    return { ok: false, events: [], status: 400, reason: 'Calendar ID not configured' };
  }
  const params = new URLSearchParams({
    key: apiKey,
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '250',
    timeMin: tMin,
    timeMax: tMax
  });
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`;
  try {
    const res = await fetch(url, { method: 'GET' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        events: [],
        status: res.status,
        reason: body?.error?.message || res.statusText || 'Calendar request failed'
      };
    }
    const items = Array.isArray(body.items) ? body.items : [];
    const label = body.summary || labelFallback || calendarId;
    return {
      ok: true,
      status: 200,
      summary: label,
      timeZone: body.timeZone || 'Asia/Kolkata',
      events: items.map(ev => normalizeEvent(ev, source, label))
    };
  } catch (err) {
    return { ok: false, events: [], status: 500, reason: err.message };
  }
}

/**
 * Fetch combined events from India Holidays calendar + user's GOOGLE_CALENDAR_ID
 */
async function getCalendarEvents({ timeMin, timeMax, forceRefresh = false } = {}) {
  const { apiKey, calendarId, holidayCalendarId, configured } = getCalendarConfig();
  const embedSrcs = [calendarId, holidayCalendarId].filter(Boolean);
  const embedUrl = embedSrcs.length > 0
    ? `https://calendar.google.com/calendar/embed?${embedSrcs.map(s => `src=${encodeURIComponent(s)}`).join('&')}&ctz=Asia%2FKolkata`
    : '';
  const openUrl = calendarId
    ? `https://calendar.google.com/calendar/u/0/r?cid=${encodeURIComponent(calendarId)}`
    : 'https://calendar.google.com';

  if (!configured) {
    return {
      configured: false,
      accessible: false,
      personalAccessible: false,
      holidayAccessible: false,
      calendarId: calendarId || '',
      holidayCalendarId,
      embedUrl,
      openUrl,
      events: [],
      reason: 'Missing GOOGLE_CALENDAR_API_KEY in .env'
    };
  }

  const now = new Date();
  const defaultMin = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const defaultMax = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 0, 23, 59, 59)).toISOString();
  const tMin = timeMin || defaultMin;
  const tMax = timeMax || defaultMax;

  const cacheKey = `${calendarId}|${holidayCalendarId}|${tMin}|${tMax}`;
  if (!forceRefresh) {
    const cached = calendarCache.get(cacheKey);
    if (cached && (Date.now() - cached.ts) <= CALENDAR_CACHE_TTL_MS) {
      return { ...cached.data, cached: true };
    }
  }

  const [holidayRes, personalRes] = await Promise.all([
    fetchSingleCalendar({
      calendarId: holidayCalendarId,
      apiKey,
      tMin,
      tMax,
      source: 'holiday',
      labelFallback: 'Holidays in India'
    }),
    calendarId && calendarId !== holidayCalendarId
      ? fetchSingleCalendar({
          calendarId,
          apiKey,
          tMin,
          tMax,
          source: 'personal',
          labelFallback: calendarId
        })
      : Promise.resolve({ ok: false, status: 0, events: [] })
  ]);

  const combined = [...holidayRes.events, ...personalRes.events].sort((a, b) =>
    (a.start || '').localeCompare(b.start || '')
  );

  const anyAccessible = holidayRes.ok || personalRes.ok;
  let personalHint = null;
  if (calendarId && !personalRes.ok) {
    personalHint = (personalRes.status === 404 || personalRes.status === 403)
      ? `India Festivals & Holidays synced! To also sync personal events from "${calendarId}", enable "Make available to public" in Google Calendar Settings -> Access permissions for events.`
      : `Personal calendar (${calendarId}): ${personalRes.reason}`;
  }

  const payload = {
    configured: true,
    accessible: anyAccessible,
    holidayAccessible: holidayRes.ok,
    personalAccessible: personalRes.ok,
    calendarId,
    holidayCalendarId,
    calendarName: holidayRes.summary || 'Holidays in India',
    timeZone: holidayRes.timeZone || personalRes.timeZone || 'Asia/Kolkata',
    embedUrl,
    openUrl,
    events: combined,
    errorCode: personalRes.ok ? 200 : personalRes.status,
    reason: personalHint
  };

  if (anyAccessible) {
    if (calendarCache.size > 30) calendarCache.delete(calendarCache.keys().next().value);
    calendarCache.set(cacheKey, { ts: Date.now(), data: payload });
  }
  return payload;
}

module.exports = {
  getCalendarConfig,
  getCalendarEvents
};
