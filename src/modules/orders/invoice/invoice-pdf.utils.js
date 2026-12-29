import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../../../templates/pdfs/pdf.css", import.meta.url), "utf8");
const currency = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (value) => currency.format(Number(value || 0));
const date = (value) => String(value).slice(0, 10).split("-").reverse().join("/");

export const invoicePdfData = (invoice) => ({
  ...invoice,
  css,
  invoice_date: date(invoice.invoice_date),
  due_date: date(invoice.due_date),
  location: [invoice.city, invoice.state, invoice.zip].filter(Boolean).join(", "),
  items: invoice.items.map((item, index) => ({
    ...item,
    line: index + 1,
    qty: Number(item.qty),
    discount: Number(item.discount),
    gst: Number(item.gst),
    rate: money(item.rate),
    taxable_amount: money(item.taxable_amount),
    amount: money(item.amount)
  })),
  gross: money(Number(invoice.subtotal) + Number(invoice.discount_amount)),
  discount: Number(invoice.discount_amount) ? money(invoice.discount_amount) : null,
  taxable: money(invoice.subtotal),
  interstate: invoice.gst_type === "igst",
  igst: money(invoice.igst_amount),
  cgst: money(invoice.cgst_amount),
  sgst: money(invoice.sgst_amount),
  adjustment: Number(invoice.round_off) ? money(invoice.round_off) : null,
  total: money(invoice.total_amount)
});
