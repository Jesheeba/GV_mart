-- Rolled-back test for 20270329100000_accounts_upgrade.sql (build-docs/features/accounts-*.md acceptance criteria).
-- Run as ONE request after the rehearsal helpers (pg_temp.chk / mkuser / as_user / as_pg), on a database that has the
-- migration. Ends in RAISE EXCEPTION 'RESULTS', so nothing is committed. Throwaway __TEST_ organisations only.
create function pg_temp.tryit(p_sql text) returns text language plpgsql as $f$
begin execute p_sql; return 'no error'; exception when others then return sqlerrm; end $f$;
-- one bill dated p_at with one line; p_cost null = no cost price
create function pg_temp.bill(p_org uuid, p_cust uuid, p_type text, p_at timestamptz, p_net numeric, p_gst numeric, p_paid numeric, p_item uuid, p_cost numeric)
returns uuid language plpgsql as $f$
declare v uuid;
begin
  insert into invoices (org_id, customer_id, type, subtotal, gst, total, amount_paid, payment_status, invoice_fy, invoice_seq, created_at)
  values (p_org, p_cust, p_type::invoice_type, p_net, p_gst, p_net + p_gst, p_paid, case when p_paid >= p_net + p_gst then 'paid' else 'due' end::payment_status, 'T', (random() * 1e9)::int, p_at) returning id into v;
  if p_item is not null then
    insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price, cost, created_at)
    values (p_org, v, case when p_type = 'spare' then 'spare' else 'product' end::item_type, p_item, 1, p_net, p_cost, p_at);
  end if;
  return v;
end $f$;

do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_ops uuid; v_sales uuid; v_tp uuid; v_m2 uuid; v_t uuid; v_cust uuid;
  v_p uuid; v_s uuid; v_sup uuid; v_bill uuid; v_sal uuid; v_e uuid; v_e2 uuid; v_a uuid; v_inv uuid; v_tk uuid;
  c_rent uuid; c_petrol uuid; c_mobile uuid; c_ads uuid; c_salary uuid; c_var uuid; c_own uuid;
  r jsonb; r2 jsonb; x text; n numeric; m date; today date := (now() at time zone 'Asia/Kolkata')::date; tm date; pm date;
begin
  tm := date_trunc('month', today)::date; pm := (tm - interval '1 month')::date;
  insert into organizations (name) values ('__TEST_accounts') returning id into v_org;
  insert into organizations (name) values ('__TEST_accounts_other') returning id into v_org2;
  v_master := pg_temp.mkuser('master', v_org); v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org); v_tp := pg_temp.mkuser('technician', v_org); v_m2 := pg_temp.mkuser('master', v_org2);
  perform pg_temp.chk('CLASS new organisation gets every category classified',
    (select count(*) = 23 and bool_and(is_classified) from expense_categories where org_id = v_org));
  select id into c_rent from expense_categories where org_id = v_org and name = 'Rent';
  select id into c_petrol from expense_categories where org_id = v_org and name = 'Petrol';
  select id into c_mobile from expense_categories where org_id = v_org and name = 'Mobile';
  select id into c_ads from expense_categories where org_id = v_org and name = 'Ad Campaign';
  select id into c_salary from expense_categories where org_id = v_org and name = 'Salary';

  execute 'set local session_replication_role = replica';
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ cust', '9000000777') returning id into v_cust;
  insert into products (org_id, name, category, brand_id, model_id, price, cost_price) values (v_org, '__TEST_ RO', 'ro', gen_random_uuid(), gen_random_uuid(), 1000, 500) returning id into v_p;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ filter', 500, 200) returning id into v_s;
  insert into suppliers (org_id, name) values (v_org, '__TEST_ supplier') returning id into v_sup;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp, true) returning id into v_t;

  -- ══ The owner's trial figures, March 2026: 9,00,000 revenue, 5,40,000 variable, 3,00,000 fixed incl. 20,000 depreciation ══
  perform pg_temp.bill(v_org, v_cust, 'product', '2026-03-10 10:00+05:30', 600000, 108000, 708000, v_p, 390000);
  v_inv := pg_temp.bill(v_org, v_cust, 'spare', '2026-03-12 10:00+05:30', 300000, 54000, 177000, v_s, 150000);
  insert into service_tickets (org_id, customer_id, type, name_of_complaint, invoice_id, ticket_no) values (v_org, v_cust, 'paid', '__TEST_', v_inv, 1) returning id into v_tk;
  insert into service_visits (org_id, ticket_id, technician_id) values (v_org, v_tk, v_t);
  insert into expenses (org_id, category, category_id, amount, date) values (v_org, 'rent', c_rent, 280000, '2026-03-05');
  insert into fixed_assets (org_id, category, name, purchase_date, in_use_date, cost, life_months) values
    (v_org, 'interior', '__TEST_ interior', '2026-03-01', '2026-03-01', 1200000, 60) returning id into v_a;
  execute 'set local session_replication_role = origin';

  perform pg_temp.as_user(v_master);
  r := report_accounts('2026-03-01', '2026-03-31');
  perform pg_temp.chk('BE revenue 9,00,000 without GST', (r #>> '{divisions,total,revenue}')::numeric = 900000, r #>> '{divisions,total,revenue}');
  perform pg_temp.chk('BE margin 40%', (r #>> '{breakeven,margin}')::numeric = 40, r ->> 'breakeven');
  perform pg_temp.chk('BE needed 7,50,000, achieved 120%, gap 1,50,000', (r #>> '{breakeven,revenue_needed}')::numeric = 750000
    and (r #>> '{breakeven,achieved}')::numeric = 120 and (r #>> '{breakeven,gap}')::numeric = 150000, r ->> 'breakeven');
  perform pg_temp.chk('BE cash (no depreciation) 7,00,000', (r #>> '{breakeven,revenue_needed_cash}')::numeric = 700000);
  perform pg_temp.chk('BE profit 60,000', (r #>> '{divisions,total,net_profit}')::numeric = 60000, r #>> '{divisions,total}');
  perform pg_temp.chk('SPLIT service visit bill is Service, not Sales', (r #>> '{divisions,sales,revenue}')::numeric = 600000 and (r #>> '{divisions,service,revenue}')::numeric = 300000);
  perform pg_temp.chk('SPLIT common cost by revenue share (2/3 of 3,00,000)', (r #>> '{divisions,sales,common_share}')::numeric = 200000, r #>> '{divisions,sales}');
  perform pg_temp.chk('COLLECTED without GST: 6,00,000 + 1,50,000', (r #>> '{divisions,total,collected}')::numeric = 750000, r #>> '{divisions,total,collected}');
  r2 := report_sales_service('2026-03-01', '2026-03-31');
  perform pg_temp.chk('no estimated cost when every item has one', (r #>> '{attention,est_cost}')::numeric = 0 and (r #>> '{attention,uncosted_bills}')::int = 0);
  r2 := report_pnl('2026-03-01', '2026-03-31');
  perform pg_temp.chk('revenue equals the P&L report without GST', (r2 #>> '{invoiced,net}')::numeric = 900000 and (r2 #>> '{collected,net}')::numeric = (r #>> '{divisions,total,collected}')::numeric, r2 ->> 'collected');
  perform pg_temp.as_pg();

  -- ══ Messy month, April 2026: every kind of cost, odd paise, a return, missing costs ══
  execute 'set local session_replication_role = replica';
  perform pg_temp.bill(v_org, v_cust, 'product', '2026-04-02 10:00+05:30', 10000.33, 1800.06, 0, v_p, 6000.11);
  perform pg_temp.bill(v_org, v_cust, 'product', '2026-04-03 10:00+05:30', 5000, 900, 5900, v_p, null);
  perform pg_temp.bill(v_org, v_cust, 'product', '2026-04-03 11:00+05:30', 1000, 180, 1180, v_p, 0);
  perform pg_temp.bill(v_org, v_cust, 'spare', '2026-04-04 10:00+05:30', 700, 126, 826, v_s, null);
  perform pg_temp.bill(v_org, v_cust, 'amc', '2026-04-05 10:00+05:30', 3000, 540, 3540, null, null);
  perform pg_temp.bill(v_org, v_cust, 'rent', '2026-04-06 10:00+05:30', 777.77, 140, 917.77, null, null);
  insert into purchase_bills (org_id, supplier_id, amount) values (v_org, v_sup, 50000) returning id into v_bill;
  insert into expenses (org_id, category, amount, ref_id, date) values (v_org, 'other', 50000, v_bill, '2026-04-07');       -- stock bill saved as Other
  insert into expenses (org_id, category, amount, date) values (v_org, 'purchase', 1234, '2026-04-07');                     -- Purchase typed by hand
  insert into expenses (org_id, category, category_id, amount, date) values (v_org, 'rent', c_rent, 1000.01, '2026-04-08');
  insert into expenses (org_id, category, category_id, amount, date) values (v_org, 'ad_campaign', c_ads, 500, '2026-04-08');
  insert into expenses (org_id, category, category_id, amount, date) values (v_org, 'petrol', c_petrol, 200, '2026-04-08') returning id into v_e;
  insert into expenses (org_id, category, amount, staff_id, date) values (v_org, 'salary', 9000, v_sales, '2026-04-30');
  insert into expenses (org_id, category, amount, staff_id, date) values (v_org, 'salary', 8000, v_ops, '2026-04-30');
  insert into salaries (org_id, technician_id, period, base, incentives, petrol_amount, maintenance_amount, recharge_amount, net, locked_at)
    values (v_org, v_t, '2026-04-01', 20000, 1500, 900, 100, 300, 22800, now()) returning id into v_sal;
  insert into expenses (org_id, category, amount, staff_id, salary_id, date) values (v_org, 'salary', 22800, v_tp, v_sal, '2026-04-30');
  insert into gift_logs (org_id, gift_id, cost, created_at) select v_org, gen_random_uuid(), 111, '2026-04-09 10:00+05:30';
  execute 'set local session_replication_role = origin';

  perform pg_temp.as_user(v_master);
  r := report_accounts('2026-04-01', '2026-04-30');
  foreach x in array array['revenue', 'collected', 'item_cost', 'direct_expenses', 'gross_profit', 'indirect_expenses', 'depreciation', 'net_profit', 'total_cost', 'common_share'] loop
    perform pg_temp.chk('SUM sales + service = total: ' || x,
      (r #>> array['divisions', 'sales', x])::numeric + (r #>> array['divisions', 'service', x])::numeric = (r #>> array['divisions', 'total', x])::numeric,
      (r #>> array['divisions', 'sales', x]) || ' + ' || (r #>> array['divisions', 'service', x]) || ' = ' || (r #>> array['divisions', 'total', x]));
  end loop;
  perform pg_temp.chk('SPLIT AMC and rental under Service', (r #>> '{divisions,service,revenue}')::numeric = 3777.77, r #>> '{divisions,service,revenue}');
  perform pg_temp.chk('PROFIT - revenue less every cost', (r #>> '{divisions,total,net_profit}')::numeric =
    (r #>> '{divisions,total,revenue}')::numeric - (r #>> '{divisions,total,total_cost}')::numeric);
  perform pg_temp.chk('STOCK bill saved as Other, and Purchase, are not expenses', (r #>> '{attention,stock_purchases}')::numeric = 51234
    and (select sum((g ->> 'amount')::numeric) from jsonb_array_elements(r -> 'expense_groups') g) = 1000.01 + 500 + 200 + 9000 + 8000 + 22800, r ->> 'expense_groups');
  perform pg_temp.chk('NO COST PRICE: estimated from the other bills of that source (6000 x 6000.11 / 10000.33)',
    (r #>> '{attention,est_cost}')::numeric = round(6000 * 6000.11 / 10000.33, 2) and (r #>> '{attention,uncosted_bills}')::int = 3
    and (r #>> '{attention,no_basis_revenue}')::numeric = 700, r ->> 'attention');
  perform pg_temp.chk('PETROL by hand next to a posted salary with petrol is flagged', (r #>> '{attention,petrol_overlap}')::numeric = 200);
  perform pg_temp.chk('CONSISTENT break-even and profit agree', ((r #>> '{breakeven,gap}')::numeric >= 0) = ((r #>> '{divisions,total,net_profit}')::numeric >= 0) or r #>> '{breakeven,status}' <> 'ok', r ->> 'breakeven');

  r := report_accounts_expenses('2026-04-01', '2026-04-30');
  perform pg_temp.chk('SALARY split adds up to the posted 22,800 in 4 parts', (select count(*) = 4 and sum((l ->> 'amount')::numeric) = 22800 from jsonb_array_elements(r) l where l ->> 'part' is not null));
  perform pg_temp.chk('SALARY parts: 20,000 salary / 1,500 incentive / 1,000 travel / 300 mobile', (select bool_and((l ->> 'amount')::numeric = case l ->> 'part' when 'salary' then 20000 when 'incentive' then 1500 when 'travel' then 1000 else 300 end)
    from jsonb_array_elements(r) l where l ->> 'part' is not null));
  perform pg_temp.chk('SALARY side by role: technician Service/Direct, sales Sales, office Common', exists (select 1 from jsonb_array_elements(r) l where l ->> 'part' = 'salary' and l ->> 'cost_centre' = 'service' and l ->> 'nature' = 'direct')
    and exists (select 1 from jsonb_array_elements(r) l where (l ->> 'amount')::numeric = 9000 and l ->> 'cost_centre' = 'sales')
    and exists (select 1 from jsonb_array_elements(r) l where (l ->> 'amount')::numeric = 8000 and l ->> 'cost_centre' = 'common'));
  perform pg_temp.chk('LINES total equals the P&L report total expenses', (select sum((l ->> 'amount')::numeric) from jsonb_array_elements(r) l)
    = (select sum((g ->> 'amount')::numeric) from jsonb_array_elements(report_pnl('2026-04-01', '2026-04-30') -> 'expenses_by_category') g));

  -- ══ Classes: default moves, override stays ══
  perform update_expense(v_e, c_petrol, 200, '2026-04-08', 'note', 'sales', null, null, null);
  perform set_expense_category_class(c_petrol, 'travel', 'common', 'indirect', 'fixed');
  perform pg_temp.chk('CLASS override stays, the rest follows the category', exists (select 1 from jsonb_array_elements(report_accounts_expenses('2026-04-01', '2026-04-30')) l
    where l ->> 'id' = v_e::text and l ->> 'cost_centre' = 'sales' and l ->> 'nature' = 'indirect' and l ->> 'behaviour' = 'fixed'));
  c_own := (create_expense_category('__TEST_ own')).id;
  perform pg_temp.chk('CLASS own category is flagged to check', (report_accounts('2026-04-01', '2026-04-30') #>> '{attention,unclassified_categories}')::int = 1);

  -- ══ Correct / remove ══
  x := pg_temp.tryit(format('select update_expense(%L, %L, 0, %L)', v_e, c_petrol, '2026-04-08'));
  perform pg_temp.chk('EDIT zero amount refused', x like '%more than zero%', x);
  x := pg_temp.tryit(format('select update_expense(%L, %L, 5, %L, null, %L)', v_e, c_petrol, '2026-04-08', 'nowhere'));
  perform pg_temp.chk('EDIT bad side refused', x like '%check constraint%', x);
  x := pg_temp.tryit(format('select update_expense(%L, %L, 5, %L, null, null, null, null, %L)', v_e, c_petrol, '2026-04-08', v_org2 || '/x.jpg'));
  perform pg_temp.chk('EDIT bill path of another organisation refused', x like '%organisation%', x);
  x := pg_temp.tryit(format('select void_expense(%L, %L)', v_e, '  '));
  perform pg_temp.chk('REMOVE needs a reason', x = 'Give a reason', x);
  x := pg_temp.tryit(format('select void_expense(%L, %L)', (select id from expenses where salary_id = v_sal), 'x'));
  perform pg_temp.chk('REMOVE posted salary refused, names the screen', x like '%HR > Salary%', x);
  x := pg_temp.tryit(format('select void_expense(%L, %L)', (select id from expenses where ref_id = v_bill), 'x'));
  perform pg_temp.chk('REMOVE supplier bill refused, names the screen', x like '%Purchase%', x);
  perform void_expense(v_e, 'typed twice');
  perform pg_temp.chk('REMOVE leaves totals and keeps who / why', not exists (select 1 from jsonb_array_elements(report_accounts_expenses('2026-04-01', '2026-04-30')) l where l ->> 'id' = v_e::text)
    and (select voided_by = v_master and void_reason = 'typed twice' and voided_at is not null from expenses where id = v_e));
  x := pg_temp.tryit(format('select void_expense(%L, %L)', v_e, 'again'));
  perform pg_temp.chk('REMOVE twice refused', x like '%already removed%', x);

  -- ══ Assets ══
  delete from expenses where id = v_e;
  perform pg_temp.chk('TRAIL client cannot delete an expense', exists (select 1 from expenses where id = v_e));
  update expenses set amount = 1 where category = 'rent';
  perform pg_temp.chk('TRAIL client cannot edit an expense directly', not exists (select 1 from expenses where amount = 1));
  insert into fixed_assets (org_id, category, name, purchase_date, in_use_date, cost, life_months) values (v_org, 'cctv', '__TEST_ cctv', '2026-04-10', '2026-04-10', 100, 3) returning id into v_a;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ASSET 100 over 3 months: 33.33 + 33.34 + 33.33 = 100', (select array_agg(c.depreciation order by g) = array[33.33, 33.34, 33.33]
    from generate_series(0, 2) g cross join lateral _asset_costs(v_org, (date '2026-04-01' + make_interval(months => g))::date, (date '2026-05-01' + make_interval(months => g))::date - 1) c where c.asset_id = v_a));
  perform pg_temp.chk('ASSET nothing before the first or after the last month', (select sum(depreciation) from _asset_costs(v_org, '2026-07-01', '2030-01-01') where asset_id = v_a) = 0
    and (select sum(depreciation) from _asset_costs(v_org, '2020-01-01', '2026-03-31') where asset_id = v_a) = 0);
  perform pg_temp.chk('ASSET 12,00,000 over 60: 20,000 a month, 2,40,000 a year, all after 60', (select sum(depreciation) from _asset_costs(v_org, '2026-03-01', '2026-03-31') c join fixed_assets f on f.id = c.asset_id and f.category = 'interior') = 20000
    and (select sum(depreciation) from _asset_costs(v_org, '2026-03-01', '2027-02-28') c join fixed_assets f on f.id = c.asset_id and f.category = 'interior') = 240000
    and (select sum(depreciation) from _asset_costs(v_org, '2026-01-01', '2040-12-31') c join fixed_assets f on f.id = c.asset_id and f.category = 'interior') = 1200000);
  perform pg_temp.chk('ASSET 10 days of a 31-day month = 10/31', (select sum(depreciation) from _asset_costs(v_org, '2026-03-01', '2026-03-10') c join fixed_assets f on f.id = c.asset_id and f.category = 'interior') = round(20000 * 10 / 31.0, 2));
  perform pg_temp.as_user(v_master);
  foreach x in array array['cost = 0', 'residual_value = 101', 'life_months = 0', 'in_use_date = date ''2026-04-01''', 'disposed_on = date ''2026-05-05''', 'disposal_amount = 5'] loop
    perform pg_temp.chk('ASSET refused: ' || x, pg_temp.tryit(format('update fixed_assets set %s where id = %L', x, v_a)) like '%check constraint%');
  end loop;
  update fixed_assets set disposed_on = '2026-05-20', disposal_amount = 40 where id = v_a;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ASSET sold in month 2 for 40: book 33.33, gain 6.67, nothing after', (select disposal_gain = 6.67 and depreciation = 33.34 from _asset_costs(v_org, '2026-05-01', '2026-05-31') where asset_id = v_a)
    and (select depreciation = 0 and disposal_gain = 0 from _asset_costs(v_org, '2026-06-01', '2026-06-30') where asset_id = v_a));
  perform pg_temp.as_user(v_master);
  r := report_accounts('2026-05-01', '2026-05-31');
  perform pg_temp.chk('ASSET gain reaches profit once', (r #>> '{divisions,total,disposal_gain}')::numeric = 6.67 and (r #>> '{divisions,total,net_profit}')::numeric = 6.67 - 20033.34, r #>> '{divisions,total}');
  perform pg_temp.chk('NO SALES: margin of the 3 months before is used and said so', r #>> '{breakeven,margin_basis}' = 'last_3_months' and r #>> '{breakeven,status}' = 'ok', r ->> 'breakeven');
  r := report_accounts('2025-01-01', '2025-01-31');
  perform pg_temp.chk('EMPTY no data at all: no error, no made-up number', r #>> '{breakeven,status}' = 'no_data' and r #>> '{breakeven,revenue_needed}' is null and (r #>> '{divisions,total,net_profit}')::numeric = 0, r ->> 'breakeven');

  -- convert, and undo
  insert into expenses (org_id, category, category_id, amount, date) values (v_org, 'other', c_own, 60000, '2026-06-05') returning id into v_e2;
  v_a := convert_expense_to_asset(v_e2, 'computers', 'Laptop', null, 36, 6000, 'common');
  perform pg_temp.chk('CONVERT expense gone, asset holds the cost, 1,500 a month', (select voided_at is not null from expenses where id = v_e2)
    and exists (select 1 from jsonb_array_elements(report_fixed_assets()) a where a ->> 'id' = v_a::text and (a ->> 'cost')::numeric = 60000 and (a ->> 'monthly')::numeric = 1500));
  x := pg_temp.tryit(format('select convert_expense_to_asset(%L, %L, %L, null, 36)', v_e2, 'computers', 'Laptop'));
  perform pg_temp.chk('CONVERT twice refused', x like '%already removed%', x);
  perform remove_fixed_asset(v_a);
  perform pg_temp.chk('CONVERT undone: expense is back', (select voided_at is null from expenses where id = v_e2) and not exists (select 1 from fixed_assets where id = v_a));

  -- ══ No margin ══
  c_var := (create_expense_category('__TEST_ var')).id;
  perform set_expense_category_class(c_var, 'other', 'common', 'direct', 'variable');
  insert into expenses (org_id, category, category_id, amount, date) values (v_org, 'other', c_var, 5000000, '2026-03-15');
  r := report_accounts('2026-03-01', '2026-03-31');
  perform pg_temp.chk('LOSS on every sale: status no_margin, no number', r #>> '{breakeven,status}' = 'no_margin' and r #>> '{breakeven,revenue_needed}' is null, r ->> 'breakeven');
  perform pg_temp.as_pg();

  -- ══ A sale billed in January, cancelled in February: January keeps it, February takes it back, cost included ══
  execute 'set local session_replication_role = replica';
  v_inv := pg_temp.bill(v_org, v_cust, 'product', '2026-01-10 10:00+05:30', 10000, 1800, 11800, v_p, 6000);
  insert into sale_cancellations (org_id, customer_id, sale_created_at, invoice_ids, reason, status, decided_at, bill_total, amount_paid, deduction_total, credit_total, refund_amount, written_off, credit_note_seq, refund_method)
    values (v_org, v_cust, '2026-01-10 10:00+05:30', array[v_inv], '__TEST_', 'approved', '2026-02-05 10:00+05:30', 11800, 11800, 0, 11800, 11800, 0, 1, 'cash') returning id into v_a;
  update invoices set cancellation_id = v_a where id = v_inv;
  execute 'set local session_replication_role = origin';
  perform pg_temp.as_user(v_master);
  r := report_accounts('2026-01-01', '2026-01-31'); r2 := report_accounts('2026-02-01', '2026-02-28');
  perform pg_temp.chk('RETURN January +4,000 gross, February -4,000', (r #>> '{divisions,total,gross_profit}')::numeric = 4000 and (r2 #>> '{divisions,total,gross_profit}')::numeric = -4000
    and (r2 #>> '{divisions,total,revenue}')::numeric = -10000, r2 #>> '{divisions,total}');
  perform pg_temp.as_pg();

  -- ══ Running month ══
  insert into expenses (org_id, category, category_id, amount, date) values (v_org, 'rent', c_rent, 30000, pm + 4), (v_org, 'other', c_mobile, 700, pm + 4), (v_org, 'other', c_mobile, 1000, tm);
  perform pg_temp.as_user(v_master);
  r := report_accounts(tm, (tm + interval '1 month')::date - 1);
  perform pg_temp.chk('RUNNING month expects the 30,000 rent, not the mobile already logged', (r ->> 'running_month')::boolean and (r #>> '{breakeven,fixed_expected}')::numeric = 30000, r ->> 'breakeven');
  perform pg_temp.chk('RUNNING month profit holds depreciation to today, break-even the whole month', (r #>> '{breakeven,depreciation}')::numeric = 20000
    and (r #>> '{divisions,total,depreciation}')::numeric = round(20000.0 * extract(day from today) / extract(day from (tm + interval '1 month')::date - 1), 2), r #>> '{divisions,total,depreciation}');
  x := pg_temp.tryit('select report_accounts(date ''2026-04-30'', date ''2026-04-01'')');
  perform pg_temp.chk('PERIOD end before start refused', x like '%valid period%', x);
  perform pg_temp.as_pg();

  -- ══ Who may see and do what ══
  foreach v_m2 in array array[v_ops, v_sales, v_tp] loop
    perform pg_temp.as_user(v_m2);
    foreach x in array array['select report_accounts(date ''2026-03-01'', date ''2026-03-31'')', 'select report_accounts_expenses(date ''2026-03-01'', date ''2026-03-31'')', 'select report_fixed_assets()',
      format('select void_expense(%L, ''x'')', v_e2), format('select update_expense(%L, %L, 1, %L)', v_e2, c_rent, '2026-06-05'), format('select convert_expense_to_asset(%L, ''tools'', ''x'', null, 5)', v_e2),
      format('select remove_fixed_asset(%L)', v_a), format('select set_expense_category_class(%L, ''other'', ''common'', ''direct'', ''fixed'')', c_rent)] loop
      perform pg_temp.chk('ROLE refused ' || (select role from profiles where id = v_m2) || ': ' || split_part(split_part(x, '(', 1), ' ', 2), pg_temp.tryit(x) <> 'no error');
    end loop;
    perform pg_temp.chk('ROLE sees no assets', (select count(*) from fixed_assets) = 0);
    perform pg_temp.as_pg();
  end loop;
  perform pg_temp.as_user(v_ops);
  perform pg_temp.chk('ROLE Operations Head can still log an expense', pg_temp.tryit(format('insert into expenses (org_id, category, amount, date) values (%L, ''parking'', 50, date ''2026-06-06'')', v_org)) = 'no error');
  perform pg_temp.chk('ROLE cannot insert a row posing as a posted salary', pg_temp.tryit(format('insert into expenses (org_id, category, amount, date, salary_id) values (%L, ''salary'', 50, date ''2026-06-06'', %L)', v_org, v_sal)) like '%row-level security%');
  perform pg_temp.as_pg();
  v_m2 := (select id from profiles where org_id = v_org2 limit 1);
  perform pg_temp.as_user(v_m2);
  perform pg_temp.chk('ORG other master sees nothing and cannot touch', (select count(*) from fixed_assets) = 0 and (report_accounts('2026-03-01', '2026-03-31') #>> '{divisions,total,revenue}')::numeric = 0
    and pg_temp.tryit(format('select void_expense(%L, ''x'')', v_e2)) = 'Expense not found');
  perform pg_temp.as_pg();
  perform pg_temp.chk('ACL anon can call none of it, helpers are private', not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
    and (p.proname in ('report_accounts', 'report_accounts_expenses', 'report_fixed_assets', 'update_expense', 'void_expense', 'convert_expense_to_asset', 'remove_fixed_asset', 'set_expense_category_class') and has_function_privilege('anon', p.oid, 'execute')
      or p.proname in ('_accounts_items', '_accounts_expense_lines', '_asset_costs', '_asset_written_off', '_editable_expense', '_expense_category_defaults', 'seed_system_expense_categories') and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))));

  raise exception 'RESULTS%', E'\n' || (select string_agg(z.line, E'\n' order by z.n) from pg_temp.res z);
end $t$;
