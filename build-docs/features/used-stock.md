# C — Used stock: per-unit tracking, refurbishment, resale (2026-12-02)

## Purpose
Know exactly how many old units we hold, where each came from, what it cost us, and turn them into money (resale or spare parts).

## Flow
1. Units arrive from exchange collection (B) or a manual "Add used unit" (walk-in buyback).
2. **Used stock** page (master/sales): each unit — product (catalogue or free text), serial, source (customer, ticket, sale), condition, photos, exchange value paid, status **Received → Refurbishing → Ready to sell → Sold**, or **Scrapped** / **Parts harvested**.
3. **Refurbish**: start → record spares used (deducted from warehouse stock at cost) + note; finish → set resale price + refurbished warranty months → Ready to sell.
4. **Sell**: New Sale "Used stock" tab lists Ready units; the bill line shows "Refurbished <product> (SN …)"; unit → Sold, linked to the bill; warranty per unit.
5. **Scrap / parts**: reason; optional spares returned to stock.

## Reports
Units taken back per month (by product/condition), current used stock by status + age, exchange paid vs refurb cost vs resale price (margin per unit), service tickets converted to sales per technician (from A).

## Architecture (detailed in C's own plan before building)
- `used_units` (+ status history), refurb spares as stock movements, an invoice line type for used units, a Settings default for refurbished warranty.
- GST for refurbished sales: standard rate first; margin scheme after the accountant.

## Acceptance criteria
1. Every collected unit appears once, with its source and cost.
2. Refurb spares reduce warehouse stock and add to the unit's cost.
3. A Ready unit can be sold once; Sold/Scrapped units can't be sold.
4. Reports match unit counts and values.
