export const en = {
  week: "Weekly",
  today: "Today",
  days: ({ days }: { days: number }) => `${days}-day`,
  hours: ({ hours }: { hours: number }) => `${hours}-hour`,
  minutes: ({ minutes }: { minutes: number }) => `${minutes}-minute`,
  other: "Other limit",
  messages: "Messages",
  resetMinutes: ({ minutes }: { minutes: number }) => `Resets in ${minutes} min`,
  resetDaysHours: ({ days, hours }: { days: number; hours: number }) => `Resets in ${days} ${days === 1 ? "day" : "days"} ${hours} hr`,
  resetDays: ({ days }: { days: number }) => `Resets in ${days} ${days === 1 ? "day" : "days"}`,
  resetHoursMinutes: ({ hours, minutes }: { hours: number; minutes: number }) => `Resets in ${hours} hr ${minutes} min`,
  resetHours: ({ hours }: { hours: number }) => `Resets in ${hours} hr`,
  underMinute: "under 1 min",
  forecastDays: ({ days, hours }: { days: number; hours: number }) =>
    `${days} ${days === 1 ? "day" : "days"}${hours ? ` ${hours} hr` : ""}`,
  forecastHours: ({ hours, minutes }: { hours: number; minutes: number }) =>
    [hours && `${hours} hr`, minutes && `${minutes} min`].filter(Boolean).join(" "),
  reached: "Limit reached",
  used: ({ percent }: { percent: number }) => `${percent}% used`,
};
