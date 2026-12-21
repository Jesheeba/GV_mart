import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Plus, Search, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Autocomplete } from "@/components/shared/Autocomplete"
import { SparePicker } from "@/components/shared/SparePicker"
import { brandsHooks, modelsHooks, productsHooks, sparesHooks, amcPlansHooks } from "@/hooks/useMasters"
import { useInventoryList } from "@/hooks/useInventory"
import { formatCurrency } from "@/lib/sale-calc"
import { productExtraParts, productMatchesQuery, productSearchLabel } from "@/lib/productSearch"
import { capQty, cartAmcFromPlan, stockAddError, type CartProductLine, type SaleCartState } from "./types"
import { SaleDiscussionCard } from "./SaleDiscussionCard"
import { DeliveryDetailsCard } from "./DeliveryDetailsCard"
import { ExchangeCard } from "./ExchangeCard"
import { SerialNumbersCard } from "./SerialNumbersCard"
import { FIELD_W } from "@/lib/fieldWidth"
import { cn } from "@/lib/utils"
import { MinNumberInput } from "@/components/shared/MinNumberInput"
import { useProfile } from "@/hooks/useProfile"
import { QuickCreateProductDialog, type QuickCreatedProduct } from "./QuickCreateProductDialog"
import { QuickCreateSpareDialog } from "./QuickCreateSpareDialog"
import type { SpareRow } from "@/services/masters"
import { canOfferCreate, quickCreateLineQty } from "./quickCreate"

const selectClass = "h-8 w-full rounded-xl border border-border bg-surface px-3.5 text-sm text-text outline-none disabled:opacity-50"

export function ItemsStep({
  orgId,
  customerId,
  cart,
  setCart,
}: {
  orgId: string
  /** Delivery address picker lists this customer's addresses. */
  customerId?: string
  cart: SaleCartState
  setCart: (updater: (c: SaleCartState) => SaleCartState) => void
}) {
  const { t } = useTranslation()
  const { data: profile } = useProfile()
  // Quick-create product/spare: master only — products/spares/inventory inserts are master/ops under RLS.
  const canQuickCreate = profile?.role === "master"
  const [quickCreateOpen, setQuickCreateOpen] = useState(false)
  const [spareCreateOpen, setSpareCreateOpen] = useState(false)
  const [spareCreateName, setSpareCreateName] = useState("")
  // SparePicker keeps its own typed text; remounting clears it once the new spare is in the cart.
  const [sparePickerKey, setSparePickerKey] = useState(0)

  const { data: brands } = brandsHooks.useList(orgId)
  const { data: models } = modelsHooks.useList(orgId)
  const { data: products } = productsHooks.useList(orgId)
  const { data: spares } = sparesHooks.useList(orgId)
  const { data: amcPlans } = amcPlansHooks.useList(orgId)
  const { data: productStock } = useInventoryList(orgId, "product")
  const { data: spareStock } = useInventoryList(orgId, "spare")

  const [productId, setProductId] = useState("")
  const [productLabel, setProductLabel] = useState("")
  const [productQuery, setProductQuery] = useState("")
  const [productQty, setProductQty] = useState("1")

  const [spareId, setSpareId] = useState("")
  const [spareQty, setSpareQty] = useState("1")

  const [amcPlanId, setAmcPlanId] = useState("")

  const [productLineIds, setProductLineIds] = useState<string[]>(() => cart.productLines.map(() => crypto.randomUUID()))
  const [spareLineIds, setSpareLineIds] = useState<string[]>(() => cart.spareLines.map(() => crypto.randomUUID()))
  const productAddBtnRef = useRef<HTMLButtonElement>(null)
  const spareAddBtnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    setProductLineIds((ids) =>
      ids.length < cart.productLines.length
        ? [...ids, ...Array.from({ length: cart.productLines.length - ids.length }, () => crypto.randomUUID())]
        : ids
    )
  }, [cart.productLines.length])
  useEffect(() => {
    setSpareLineIds((ids) =>
      ids.length < cart.spareLines.length
        ? [...ids, ...Array.from({ length: cart.spareLines.length - ids.length }, () => crypto.randomUUID())]
        : ids
    )
  }, [cart.spareLines.length])

  // Skip/Revoke (20260923) — a new sale can only pick active products/
  // spares; this is a create-only picker, so there's no "existing line"
  // to preserve if it's since been archived.
  const activeProducts = useMemo(() => (products ?? []).filter((p) => p.is_active), [products])
  // Brand/Model/Product are three master tables, but one search box: typing
  // a brand name ("Amaron") surfaces its products the same as typing the
  // product's own name would (see src/lib/productSearch.ts).
  const productSuggestions = useMemo(
    () => activeProducts.filter((p) => productMatchesQuery(p, productQuery)),
    [activeProducts, productQuery]
  )
  const activeSpares = useMemo(() => (spares ?? []).filter((s) => s.is_active), [spares])
  const selectedProduct = (products ?? []).find((p) => p.id === productId)
  const selectedSpare = (spares ?? []).find((s) => s.id === spareId)
  const roProductLine = cart.productLines.find((l) => l.category === "ro")

  function stockFor(itemId: string, list: typeof productStock) {
    return list?.find((r) => r.item_id === itemId)?.stock_qty
  }

  const [stockError, setStockError] = useState<{ key: string; count: number; name: string } | null>(null)
  const inCart = (lines: { id: string; qty: number }[], id: string) => lines.filter((l) => l.id === id).reduce((n, l) => n + l.qty, 0)

  function addProduct() {
    if (!selectedProduct) return
    const blocked = stockAddError(
      stockFor(selectedProduct.id, productStock),
      inCart(cart.productLines.map((l) => ({ id: l.productId, qty: l.qty })), selectedProduct.id),
      Math.max(1, Math.floor(Number(productQty) || 1))
    )
    if (blocked) {
      setStockError({ ...blocked, name: selectedProduct.name })
      return
    }
    setStockError(null)
    const brand = (brands ?? []).find((b) => b.id === selectedProduct.brand_id)
    const model = (models ?? []).find((m) => m.id === selectedProduct.model_id)
    pushProductLine(selectedProduct, brand?.name ?? "—", model?.name ?? "—", Math.max(1, Math.floor(Number(productQty) || 1)))
  }

  function pushProductLine(p: { id: string; name: string; category: CartProductLine["category"]; price: number; warranty_months: number }, brandName: string, modelName: string, qty: number) {
    const line: CartProductLine = {
      productId: p.id,
      name: p.name,
      brandName,
      modelName,
      category: p.category,
      price: Number(p.price),
      qty,
      warranty: false,
      warrantyMonths: p.warranty_months,
      installation: false,
    }
    setCart((c) => ({ ...c, productLines: [...c.productLines, line] }))
    setProductLineIds((ids) => [...ids, crypto.randomUUID()])
    setProductId("")
    setProductLabel("")
    setProductQuery("")
    setProductQty("1")
  }

  // Brand-new product: its only stock is the opening stock just added, so no cart line can hold it yet.
  function addQuickCreated({ product, brandName, modelName, openingStock }: QuickCreatedProduct) {
    setStockError(null)
    pushProductLine(product, brandName, modelName, quickCreateLineQty(productQty, openingStock))
  }

  // Brand-new spare: its only stock is the opening stock just added.
  function addQuickCreatedSpare(spare: SpareRow, openingStock: number) {
    setStockError(null)
    const qty = quickCreateLineQty(spareQty, openingStock)
    setCart((c) => ({ ...c, spareLines: [...c.spareLines, { spareId: spare.id, name: spare.name, price: Number(spare.price), qty }] }))
    setSpareLineIds((ids) => [...ids, crypto.randomUUID()])
    setSpareId("")
    setSpareQty("1")
    setSparePickerKey((k) => k + 1)
  }

  function addSpare() {
    if (!selectedSpare) return
    const qty = Math.max(1, Math.floor(Number(spareQty) || 1))
    const blocked = stockAddError(
      stockFor(selectedSpare.id, spareStock),
      inCart(cart.spareLines.map((l) => ({ id: l.spareId, qty: l.qty })), selectedSpare.id),
      qty
    )
    if (blocked) {
      setStockError({ ...blocked, name: selectedSpare.name })
      return
    }
    setStockError(null)
    setCart((c) => ({
      ...c,
      spareLines: [...c.spareLines, { spareId: selectedSpare.id, name: selectedSpare.name, price: Number(selectedSpare.price), qty }],
    }))
    setSpareLineIds((ids) => [...ids, crypto.randomUUID()])
    setSpareId("")
    setSpareQty("1")
  }

  function updateProductLine(index: number, patch: Partial<CartProductLine>) {
    setCart((c) => ({ ...c, productLines: c.productLines.map((l, i) => (i === index ? { ...l, ...patch } : l)) }))
  }
  function removeProductLine(index: number) {
    setProductLineIds((ids) => ids.filter((_, i) => i !== index))
    setCart((c) => ({ ...c, productLines: c.productLines.filter((_, i) => i !== index) }))
    productAddBtnRef.current?.focus()
  }
  function updateSpareQty(index: number, qty: number) {
    setCart((c) => ({ ...c, spareLines: c.spareLines.map((l, i) => (i === index ? { ...l, qty } : l)) }))
  }
  function removeSpareLine(index: number) {
    setSpareLineIds((ids) => ids.filter((_, i) => i !== index))
    setCart((c) => ({ ...c, spareLines: c.spareLines.filter((_, i) => i !== index) }))
    spareAddBtnRef.current?.focus()
  }

  function addAmc() {
    if (!roProductLine || !amcPlanId) return
    const plan = (amcPlans ?? []).find((p) => p.id === amcPlanId)
    if (!plan) return
    const amc = cartAmcFromPlan(roProductLine, plan)
    setCart((c) => ({ ...c, amc }))
    setAmcPlanId("")
  }
  function removeAmc() {
    setCart((c) => ({ ...c, amc: null }))
  }

  return (
    <div className="space-y-4">
      <Card className="gap-3 px-5">
        <Tabs defaultValue="product">
          <TabsList>
            <TabsTrigger value="product">{t("sales.items.productTab")}</TabsTrigger>
            <TabsTrigger value="spare">{t("sales.items.spareTab")}</TabsTrigger>
          </TabsList>

          <TabsContent value="product">
            <div className="grid grid-cols-1 gap-2 px-1 pt-3 sm:grid-cols-[2fr_1fr]">
              <Autocomplete
                value={productId ? productLabel : productQuery}
                onChange={(v) => {
                  setProductQuery(v)
                  setProductId("")
                }}
                onSelect={(p) => {
                  // out of stock: shown in the list (red "0 in stock") but can't be picked
                  if ((stockFor(p.id, productStock) ?? 0) <= 0) {
                    setStockError({ key: "sales.items.outOfStock", count: 0, name: p.name })
                    setProductQuery("")
                    return
                  }
                  setStockError(null)
                  setProductId(p.id)
                  setProductLabel(productSearchLabel(p))
                }}
                suggestions={productSuggestions}
                openOnFocus
                icon={<Search className="size-4" />}
                placeholder={t("sales.items.selectProduct")}
                emptyMessage={t("common.noData")}
                onCreate={canQuickCreate && !productId && canOfferCreate(products ?? [], productQuery) ? () => setQuickCreateOpen(true) : undefined}
                createLabel={t("sales.items.quickCreate.option", { value: productQuery.trim() })}
                getKey={(p) => p.id}
                getLabel={(p) => {
                  const stock = stockFor(p.id, productStock) ?? 0
                  return (
                    <span>
                      {productSearchLabel(p)} <span className="text-text-muted">— {formatCurrency(Number(p.price))}</span>{" "}
                      <span className={stock > 0 ? "text-text-muted" : "text-danger"}>({t("sales.items.stockShort", { count: stock })})</span>
                    </span>
                  )
                }}
                inputClassName="h-8"
              />
              <Input type="number" inputMode="numeric" min={1} step={1} value={productQty} onChange={(e) => setProductQty(e.target.value)} placeholder={t("sales.items.qty")} aria-label={t("sales.items.qty")} className={cn("h-8", FIELD_W.qty)} />
            </div>
            <div className="flex items-center justify-between px-1 pt-2">
              <p className="text-xs text-text-muted">
                {selectedProduct
                  ? t("sales.items.stockHint", { count: stockFor(selectedProduct.id, productStock) ?? 0 })
                  : t(canQuickCreate ? "sales.items.pickOrCreateProductHint" : "sales.items.pickProductHint")}
              </p>
              <Button ref={productAddBtnRef} type="button" size="sm" disabled={!selectedProduct} onClick={addProduct}>
                <Plus className="size-3.5" />
                {t("sales.items.add")}
              </Button>
            </div>
          </TabsContent>

          {canQuickCreate ? (
            <QuickCreateProductDialog
              open={quickCreateOpen}
              orgId={orgId}
              initialName={productQuery}
              initialQty={productQty}
              onOpenChange={setQuickCreateOpen}
              onCreated={addQuickCreated}
            />
          ) : null}

          <TabsContent value="spare">
            <div className="grid grid-cols-2 gap-2 px-1 pt-3 sm:grid-cols-3">
              <SparePicker
                key={sparePickerKey}
                className="sm:col-span-2"
                inputClassName="h-8"
                spares={activeSpares}
                value={spareId}
                onChange={(id) => {
                  const spare = (spares ?? []).find((s) => s.id === id)
                  if (id && spare && (stockFor(id, spareStock) ?? 0) <= 0) {
                    setStockError({ key: "sales.items.outOfStock", count: 0, name: spare.name })
                    setSpareId("")
                    return
                  }
                  setStockError(null)
                  setSpareId(id)
                }}
                placeholder={t("sales.items.selectSpare")}
                renderMeta={(s) => `${formatCurrency(Number(s.price))} (${t("sales.items.stockShort", { count: stockFor(s.id, spareStock) ?? 0 })})`}
                onCreate={
                  canQuickCreate
                    ? (typed) => {
                        setSpareCreateName(typed)
                        setSpareCreateOpen(true)
                      }
                    : undefined
                }
                createLabel={(typed) => t("sales.items.quickCreate.spareOption", { value: typed })}
              />
              <Input type="number" inputMode="numeric" min={1} step={1} value={spareQty} onChange={(e) => setSpareQty(e.target.value)} placeholder={t("sales.items.qty")} aria-label={t("sales.items.qty")} className={cn("h-8", FIELD_W.qty)} />
            </div>
            <div className="flex justify-end px-1 pt-2">
              <Button ref={spareAddBtnRef} type="button" size="sm" disabled={!selectedSpare} onClick={addSpare}>
                <Plus className="size-3.5" />
                {t("sales.items.add")}
              </Button>
            </div>
          </TabsContent>

          {canQuickCreate ? (
            <QuickCreateSpareDialog
              open={spareCreateOpen}
              orgId={orgId}
              initialName={spareCreateName}
              initialQty={spareQty}
              onOpenChange={setSpareCreateOpen}
              onCreated={addQuickCreatedSpare}
            />
          ) : null}
        </Tabs>
        {stockError ? (
          <p role="alert" className="mx-1 rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">
            {t(stockError.key, { name: stockError.name, count: stockError.count })}
          </p>
        ) : null}
      </Card>

      {cart.productLines.length === 0 && cart.spareLines.length === 0 ? (
        <p className="px-1 text-sm text-text-muted">{t("sales.items.emptyCart")}</p>
      ) : null}

      {cart.productLines.map((line, i) => (
        <Card key={productLineIds[i] ?? line.productId} size="sm" className="gap-2 px-4">
          <div className="flex items-start justify-between px-1">
            <div>
              <p className="text-sm font-semibold text-text">{line.name}</p>
              <p className="text-xs text-text-muted">
                {[...productExtraParts(line.name, line.brandName, line.modelName), t(`masters.categories.${line.category}`)].join(" · ")}
              </p>
            </div>
            <Button type="button" size="icon-xs" variant="ghost" onClick={() => removeProductLine(i)}>
              <Trash2 className="size-3.5 text-danger" />
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3 px-1">
            <Input
              type="number"
              min={1}
              step={1}
              value={line.qty}
              onChange={(e) =>
                updateProductLine(i, {
                  qty: capQty(Number(e.target.value), stockFor(line.productId, productStock), cart.productLines.reduce((n, l, j) => (j !== i && l.productId === line.productId ? n + l.qty : n), 0)),
                })
              }
              className="w-20"
            />
            <span className="text-sm text-text-muted">{formatCurrency(line.price)} × {line.qty} = {formatCurrency(line.price * line.qty)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-4 border-t border-border px-1 pt-2">
            <label className="flex items-center gap-2 text-sm text-text">
              <input type="checkbox" checked={line.warranty} onChange={(e) => updateProductLine(i, e.target.checked ? { warranty: true } : { warranty: false, serials: undefined })} />
              {t("sales.items.warranty")}
            </label>
            {line.warranty ? (
              <span className="flex items-center gap-1.5 text-sm text-text-muted">
                {t("sales.items.warrantyMonths")}
                <MinNumberInput
                  value={line.warrantyMonths}
                  aria-label={t("sales.items.warrantyMonths")}
                  onValueChange={(warrantyMonths) => updateProductLine(i, { warrantyMonths })}
                  className="w-16"
                />
              </span>
            ) : null}
            <label className="flex items-center gap-2 text-sm text-text">
              <input type="checkbox" checked={line.installation} onChange={(e) => updateProductLine(i, { installation: e.target.checked })} />
              {t("sales.items.installation")}
            </label>
            <label className="flex items-center gap-2 text-sm text-text">
              <input type="checkbox" checked={!!line.delivery} onChange={(e) => updateProductLine(i, { delivery: e.target.checked })} />
              {t("sales.delivery.tick")}
            </label>
          </div>
          {line.delivery ? (
            <p className="px-1 text-xs text-info">{t(line.installation ? "sales.delivery.noteWithInstallation" : "sales.delivery.note")}</p>
          ) : line.installation ? (
            <p className="px-1 text-xs text-info">{t("sales.items.installationNote")}</p>
          ) : null}
        </Card>
      ))}

      {cart.spareLines.map((line, i) => (
        <Card key={spareLineIds[i] ?? line.spareId} size="sm" className="gap-2 px-4">
          <div className="flex items-center justify-between px-1">
            <p className="text-sm font-semibold text-text">{line.name}</p>
            <Button type="button" size="icon-xs" variant="ghost" onClick={() => removeSpareLine(i)}>
              <Trash2 className="size-3.5 text-danger" />
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3 px-1">
            <Input
              type="number"
              min={1}
              step={1}
              value={line.qty}
              onChange={(e) =>
                updateSpareQty(i, capQty(Number(e.target.value), stockFor(line.spareId, spareStock), cart.spareLines.reduce((n, l, j) => (j !== i && l.spareId === line.spareId ? n + l.qty : n), 0)))
              }
              className="w-20"
            />
            <span className="text-sm text-text-muted">{formatCurrency(line.price)} × {line.qty} = {formatCurrency(line.price * line.qty)}</span>
          </div>
        </Card>
      ))}

      {roProductLine ? (
        <Card size="sm" className="gap-2 px-4 border-accent/40">
          <p className="px-1 text-sm font-semibold text-text">{t("sales.items.amcAddonTitle", { product: roProductLine.name })}</p>
          {cart.amc ? (
            <div className="flex items-center justify-between px-1">
              <span className="text-sm text-text">
                {cart.amc.planName} — {formatCurrency(cart.amc.price)}
              </span>
              <Button type="button" size="sm" variant="outline" onClick={removeAmc}>
                {t("common.remove")}
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 px-1">
              <select className={`${selectClass} max-w-64`} value={amcPlanId} onChange={(e) => setAmcPlanId(e.target.value)}>
                <option value="">{t("sales.items.selectAmcPlan")}</option>
                {(amcPlans ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.years}y) — {formatCurrency(cartAmcFromPlan(roProductLine, p).price)}
                  </option>
                ))}
              </select>
              <Button type="button" size="sm" disabled={!amcPlanId} onClick={addAmc}>
                <Plus className="size-3.5" />
                {t("sales.items.add")}
              </Button>
            </div>
          )}
        </Card>
      ) : null}

      <SerialNumbersCard cart={cart} setCart={setCart} />

      <DeliveryDetailsCard orgId={orgId} customerId={customerId} cart={cart} setCart={setCart} />

      <ExchangeCard cart={cart} setCart={setCart} />

      <SaleDiscussionCard cart={cart} setCart={setCart} keys={["amc"]} title="sales.discussion.title" />
    </div>
  )
}
