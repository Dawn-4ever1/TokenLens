export const en = {
  shortcuts: "Quick ranges",
  previousMonth: "Previous month",
  nextMonth: "Next month",
  chooseEnd: "Choose end date",
  dayCount: ({ days }: { days: number }) => <>{"· "}{days}{" "}{days === 1 ? "day" : "days"}</>,
  chooseStart: "Choose start date",
  inclusiveHint: "Both dates are included, using the dashboard time zone",
};
