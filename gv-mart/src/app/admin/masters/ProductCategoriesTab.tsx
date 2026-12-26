import { useTranslation } from "react-i18next"
import { EntityCrudTable, type CrudFieldDef } from "@/components/shared/EntityCrudTable"
import { productCategoriesHooks, productsHooks } from "@/hooks/useMasters"
import { useProfile } from "@/hooks/useProfile"
import { checkProductCategoryName } from "@/lib/productCategory"
import type { ProductCategoryRow } from "@/services/masters"

// Product categories (build-docs/features/product-categories.md): rename / switch off / delete.
// Adding usually happens inline on the product form ("+ Add New Category").
// Defaults and categories in use can't be deleted (the DB refuses too) — switch them off instead.
export function ProductCategoriesTab() {
  const { t } = useTranslation()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id

  const { data: rows, isLoading, isError, refetch } = productCategoriesHooks.useList(orgId)
  const { data: products } = productsHooks.useList(orgId)
  const createMut = productCategoriesHooks.useCreate()
  const updateMut = productCategoriesHooks.useUpdate()
  const deleteMut = productCategoriesHooks.useDelete()

  const validName = (raw: string, selfId?: string) => {
    const check = checkProductCategoryName(raw, rows ?? [], selfId)
    if (!check.ok) throw new Error(t(`masters.productCategories.errors.${check.error}`))
    return check.name
  }
  // Paid service schedule interval (paid-service-schedule.md; DB: product_categories_service_interval_chk)
  const validInterval = (raw: string | undefined) => {
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 1 || n > 24) throw new Error(t("masters.productCategories.errors.interval"))
    return n
  }

  const fields: CrudFieldDef[] = [
    { key: "name", label: t("masters.productCategories.name"), type: "text", required: true },
    { key: "service_interval_months", label: t("masters.productCategories.serviceInterval"), type: "number", required: true, defaultValue: "3" },
    {
      key: "is_active",
      label: t("masters.productCategories.active"),
      type: "select",
      defaultValue: "true",
      options: [
        { value: "true", label: t("common.yes") },
        { value: "false", label: t("common.no") },
      ],
    },
  ]

  return (
    <EntityCrudTable<ProductCategoryRow>
      fields={fields}
      rows={rows ?? []}
      getId={(r) => r.id}
      loading={isLoading}
      error={isError ? t("masters.loadFailed") : null}
      onRetry={() => refetch()}
      isMutating={createMut.isPending || updateMut.isPending}
      addLabel={t("masters.productCategories.add")}
      emptyMessage={t("masters.productCategories.empty")}
      toFormValues={(r) => ({ name: r.name, service_interval_months: String(r.service_interval_months), is_active: String(r.is_active) })}
      columns={[
        {
          key: "name",
          header: t("masters.productCategories.name"),
          render: (r) => (
            <span className="font-medium text-text">
              {r.name}
              {r.is_default ? <span className="ml-1.5 text-xs font-normal text-text-muted">{t("masters.productCategories.default")}</span> : null}
            </span>
          ),
        },
        { key: "service_interval_months", header: t("masters.productCategories.serviceInterval"), render: (r) => r.service_interval_months },
        { key: "is_active", header: t("masters.productCategories.active"), render: (r) => (r.is_active ? t("masters.active") : t("masters.inactive")) },
        {
          key: "used",
          header: t("masters.productCategories.products"),
          render: (r) => (products ?? []).filter((p) => p.product_category_id === r.id).length,
        },
      ]}
      onCreate={(v) => createMut.mutateAsync({ org_id: orgId!, name: validName(v.name), service_interval_months: validInterval(v.service_interval_months), is_active: v.is_active !== "false" })}
      onUpdate={(id, v) => updateMut.mutateAsync({ id, patch: { name: validName(v.name, id), service_interval_months: validInterval(v.service_interval_months), is_active: v.is_active !== "false" } })}
      onDelete={(id) => deleteMut.mutateAsync(id)}
      checkCanDelete={async (id) => {
        const row = (rows ?? []).find((r) => r.id === id)
        return !!row && !row.is_default && !(products ?? []).some((p) => p.product_category_id === id)
      }}
      cannotDeleteMessage={t("masters.productCategories.cannotDelete")}
    />
  )
}
