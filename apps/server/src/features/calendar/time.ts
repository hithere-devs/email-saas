/*
 * Clocks and time zones. Repeating events and whole days are worked out on the clock of a place,
 * and only then turned into moments, because that is how people mean them: "every Monday at nine"
 * stays at nine when the clocks change.
 */

export const MINUTE = 60_000;
export const DAY = 86_400_000;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: string) {
  let found = formats.get(zone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formats.set(zone, found);
  }
  return found;
}

/** What the clock there shows, written as if it were UTC. */
export function wallOf(date: Date, zone: string): number {
  if (zone === "UTC") return date.getTime();
  const p: Record<string, number> = {};
  for (const { type, value } of format(zone).formatToParts(date)) p[type] = Number(value);
  return Date.UTC(
    p.year as number,
    (p.month as number) - 1,
    p.day,
    p.hour,
    p.minute,
    p.second,
    ((date.getTime() % 1000) + 1000) % 1000,
  );
}

/**
 * The moment a clock there shows this time. A time that happens twice, when the clocks go back, is
 * the first one. A time that is skipped, when they go forward, moves on by the hour that is missing.
 * Both are what the calendar standard says.
 */
export function fromWall(wall: number, zone: string): Date {
  if (zone === "UTC") return new Date(wall);
  const offset = (at: number) => wallOf(new Date(at), zone) - at;
  const before = offset(wall - DAY);
  const after = offset(wall + DAY);
  const first = new Date(wall - before);
  if (before === after || wallOf(first, zone) === wall) return first;
  const second = new Date(wall - after);
  return wallOf(second, zone) === wall ? second : first;
}

/** "2027-01-04" on the calendar there. */
export const dayOf = (date: Date, zone: string) =>
  new Date(wallOf(date, zone)).toISOString().slice(0, 10);
export const dayStart = (day: string, zone: string) => fromWall(Date.parse(`${day}T00:00Z`), zone);
export const addDays = (day: string, count: number) =>
  new Date(Date.parse(`${day}T00:00Z`) + count * DAY).toISOString().slice(0, 10);
export const weekday = (day: string) => new Date(`${day}T00:00Z`).getUTCDay();
/** A moment on that day, by minutes after midnight on the clock there. */
export const onDay = (day: string, minutes: number, zone: string) =>
  fromWall(Date.parse(`${day}T00:00Z`) + minutes * MINUTE, zone);

const isZone = (name: string) => {
  try {
    format(name);
    return true;
  } catch {
    return false;
  }
};

/** Outlook and Exchange name time zones their own way. */
const windows = `Afghanistan=Asia/Kabul
Alaskan=America/Anchorage
Arab=Asia/Riyadh
Arabian=Asia/Dubai
Arabic=Asia/Baghdad
Argentina=America/Argentina/Buenos_Aires
Atlantic=America/Halifax
AUS Central=Australia/Darwin
AUS Eastern=Australia/Sydney
Azerbaijan=Asia/Baku
Azores=Atlantic/Azores
Bahia=America/Bahia
Bangladesh=Asia/Dhaka
Belarus=Europe/Minsk
Canada Central=America/Regina
Cape Verde=Atlantic/Cape_Verde
Caucasus=Asia/Yerevan
Cen. Australia=Australia/Adelaide
Central=America/Chicago
Central America=America/Guatemala
Central Asia=Asia/Almaty
Central Brazilian=America/Cuiaba
Central Europe=Europe/Budapest
Central European=Europe/Warsaw
Central Pacific=Pacific/Guadalcanal
China=Asia/Shanghai
Cuba=America/Havana
E. Africa=Africa/Nairobi
E. Australia=Australia/Brisbane
E. Europe=Europe/Chisinau
E. South America=America/Sao_Paulo
Eastern=America/New_York
Egypt=Africa/Cairo
Ekaterinburg=Asia/Yekaterinburg
Fiji=Pacific/Fiji
FLE=Europe/Kiev
Georgian=Asia/Tbilisi
GMT=Europe/London
Greenland=America/Godthab
Greenwich=Atlantic/Reykjavik
GTB=Europe/Bucharest
Hawaiian=Pacific/Honolulu
India=Asia/Kolkata
Iran=Asia/Tehran
Israel=Asia/Jerusalem
Jordan=Asia/Amman
Kaliningrad=Europe/Kaliningrad
Korea=Asia/Seoul
Libya=Africa/Tripoli
Line Islands=Pacific/Kiritimati
Mauritius=Indian/Mauritius
Middle East=Asia/Beirut
Montevideo=America/Montevideo
Morocco=Africa/Casablanca
Mountain=America/Denver
Mountain (Mexico)=America/Mazatlan
Central (Mexico)=America/Mexico_City
Eastern (Mexico)=America/Cancun
Pacific (Mexico)=America/Tijuana
Myanmar=Asia/Rangoon
N. Central Asia=Asia/Novosibirsk
Namibia=Africa/Windhoek
Nepal=Asia/Katmandu
New Zealand=Pacific/Auckland
Newfoundland=America/St_Johns
North Asia=Asia/Krasnoyarsk
North Asia East=Asia/Irkutsk
Pacific=America/Los_Angeles
Pacific SA=America/Santiago
Pakistan=Asia/Karachi
Paraguay=America/Asuncion
Romance=Europe/Paris
Russian=Europe/Moscow
SA Eastern=America/Cayenne
SA Pacific=America/Bogota
SA Western=America/La_Paz
Samoa=Pacific/Apia
SE Asia=Asia/Bangkok
Singapore=Asia/Singapore
South Africa=Africa/Johannesburg
Sri Lanka=Asia/Colombo
Syria=Asia/Damascus
Taipei=Asia/Taipei
Tasmania=Australia/Hobart
Tokyo=Asia/Tokyo
Tonga=Pacific/Tongatapu
Turkey=Europe/Istanbul
Ulaanbaatar=Asia/Ulaanbaatar
US Eastern=America/Indianapolis
US Mountain=America/Phoenix
Venezuela=America/Caracas
Vladivostok=Asia/Vladivostok
W. Australia=Australia/Perth
W. Central Africa=Africa/Lagos
W. Europe=Europe/Berlin
West Asia=Asia/Tashkent
West Pacific=Pacific/Port_Moresby
Yakutsk=Asia/Yakutsk`;
const byWindowsName = new Map(
  windows.split("\n").map((line) => line.split("=") as [string, string]),
);

/** The standard name for whatever a calendar program calls a time zone. Null when it is unknown. */
export function zoneNamed(name: string): string | null {
  const plain = name.trim().replace(/^"|"$/g, "");
  if (!plain) return null;
  if (/^(utc|gmt|z|etc\/utc|coordinated universal time)$/i.test(plain)) return "UTC";
  if (isZone(plain)) return plain;
  // "/mozilla.org/20050126_1/Europe/Berlin", and "(UTC+01:00) Amsterdam, Berlin"
  const parts = plain.split("/");
  for (let from = 1; from < parts.length; from++) {
    const tail = parts.slice(from).join("/");
    if (tail.includes("/") && isZone(tail)) return tail;
  }
  const windowsName = plain
    .replace(/\s*(standard|daylight|summer) time\b/i, "")
    .replace(/\s*\(standard\)/i, "")
    .trim();
  return byWindowsName.get(windowsName) ?? null;
}

const likely = [
  "Europe/London",
  "Europe/Berlin",
  "Europe/Helsinki",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Asia/Kolkata",
  "Asia/Dubai",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "America/Sao_Paulo",
];
/** A zone with the same offsets in winter and summer, for names nobody else knows. In minutes. */
export function zoneLike(offsets: number[], now = new Date()): string | null {
  const wanted = [...new Set(offsets)].sort((a, b) => a - b).join();
  if (!wanted) return null;
  const year = now.getUTCFullYear();
  const fits = (zone: string) => {
    const seen = [Date.UTC(year, 0, 15), Date.UTC(year, 6, 15)].map(
      (at) => (wallOf(new Date(at), zone) - at) / MINUTE,
    );
    return [...new Set(seen)].sort((a, b) => a - b).join() === wanted;
  };
  return likely.find(fits) ?? Intl.supportedValuesOf("timeZone").find(fits) ?? null;
}
