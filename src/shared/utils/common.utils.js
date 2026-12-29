export const normalize = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase();
export function financialYearDates() {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const part = (type) => today.find((value) => value.type === type).value;
  const year = Number(part("year"));
  return {
    from_date: `${Number(part("month")) < 4 ? year - 1 : year}-04-01`,
    to_date: `${year}-${part("month")}-${part("day")}`
  };
}
