-- Customer rates the service from a WhatsApp link (2026-12-19, build-docs/features/customer-whatsapp-rating.md).
--
-- The technician no longer collects the rating on his own phone. After a job, wa-scheduled-tasks sends the approved
-- gvm_customer_feedback template with a one-time link /rate/<token>; the customer rates 1-5 on a page that needs no login.
-- The Google review button shows only at or above settings.review_link_min_stars (owner sets 5).
--
-- Security: the page talks to the rate-visit Edge Function (service_role), never to these objects directly. The table and
-- all three functions are service_role only; anon/authenticated get nothing (keeps anon EXECUTE at zero, 2026-08-27 fix).
-- Only a SHA-256 hash of the token is stored.

create table public.rating_links (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  visit_id uuid not null unique references public.service_visits (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  used_at timestamptz,
  google_opened_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.rating_links enable row level security;
revoke all on table public.rating_links from public, anon, authenticated;
grant select, insert, update, delete on table public.rating_links to service_role;

-- What the page shows for a token. Never raises for a bad token: returns status invalid|expired|rated|open.
create function public.get_rating_link_view(p_token_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_link public.rating_links;
  v_rating public.ratings;
  v_settings public.settings;
  v_customer text;
  v_technician text;
  v_complaint text;
begin
  select * into v_link from public.rating_links where token_hash = p_token_hash;
  if v_link.id is null then
    return jsonb_build_object('status', 'invalid');
  end if;

  select * into v_settings from public.settings where org_id = v_link.org_id;
  select * into v_rating from public.ratings where visit_id = v_link.visit_id;
  if v_rating.id is not null then
    return jsonb_build_object(
      'status', 'rated',
      'stars', v_rating.stars,
      'google_review_url', case when v_rating.stars >= coalesce(v_settings.review_link_min_stars, 5)
                                then nullif(btrim(v_settings.google_review_url), '') end
    );
  end if;

  if v_link.expires_at <= now() then
    return jsonb_build_object('status', 'expired');
  end if;

  select split_part(btrim(c.name), ' ', 1), t.name_of_complaint, split_part(btrim(p.full_name), ' ', 1)
    into v_customer, v_complaint, v_technician
  from public.service_visits v
  join public.service_tickets t on t.id = v.ticket_id
  left join public.customers c on c.id = t.customer_id
  left join public.technicians tech on tech.id = v.technician_id
  left join public.profiles p on p.id = tech.profile_id
  where v.id = v_link.visit_id;

  return jsonb_build_object('status', 'open', 'customer_name', v_customer, 'technician_name', v_technician, 'complaint', v_complaint);
end;
$function$;

-- Records the customer's rating. One rating per visit, enforced by a row lock on the link plus ratings.visit_id unique.
-- Returns status ok|invalid|expired|already_rated|not_completed; bad stars/review raise (the Edge Function validates first).
create function public.submit_rating_via_link(p_token_hash text, p_stars integer, p_review text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_link public.rating_links;
  v_settings public.settings;
  v_visit public.service_visits;
  v_review text := nullif(btrim(coalesce(p_review, '')), '');
  v_rating_id uuid;
  v_customer text;
  v_complaint text;
begin
  if p_stars is null or p_stars < 1 or p_stars > 5 then
    raise exception 'submit_rating_via_link: stars must be between 1 and 5';
  end if;
  if v_review is not null and char_length(v_review) > 1000 then
    raise exception 'submit_rating_via_link: review longer than 1000 characters';
  end if;

  select * into v_link from public.rating_links where token_hash = p_token_hash for update;
  if v_link.id is null then
    return jsonb_build_object('status', 'invalid');
  end if;
  if exists (select 1 from public.ratings where visit_id = v_link.visit_id) then
    return jsonb_build_object('status', 'already_rated');
  end if;
  if v_link.expires_at <= now() then
    return jsonb_build_object('status', 'expired');
  end if;

  select * into v_visit from public.service_visits where id = v_link.visit_id and org_id = v_link.org_id;
  if v_visit.id is null or v_visit.timer_end is null then
    return jsonb_build_object('status', 'not_completed');
  end if;

  -- google_review_clicked = true: "review credited to the technician" (owner choice 2026-12-19: credit on any customer
  -- rating). It feeds the review allowance / 'review' incentive, both of which only act while review_incentives_enabled.
  insert into public.ratings (org_id, visit_id, stars, review, google_review_clicked)
  values (v_link.org_id, v_link.visit_id, p_stars, v_review, true)
  returning id into v_rating_id;

  update public.rating_links set used_at = now() where id = v_link.id;

  select * into v_settings from public.settings where org_id = v_link.org_id;
  if p_stars < coalesce(v_settings.review_link_min_stars, 5) then
    select c.name, t.name_of_complaint into v_customer, v_complaint
    from public.service_tickets t left join public.customers c on c.id = t.customer_id
    where t.id = v_visit.ticket_id;

    insert into public.notifications (org_id, role, type, title, body, ref_id)
    select v_link.org_id, r.role, 'low_rating', 'Low customer rating received',
           format('%s-star rating from %s (%s) via the WhatsApp link. Please call the customer.',
                  p_stars, coalesce(v_customer, 'a customer'), coalesce(v_complaint, 'service')),
           v_rating_id
    from (values ('operation_admin'::public.user_role), ('master'::public.user_role)) as r(role);
  end if;

  return jsonb_build_object(
    'status', 'ok',
    'google_review_url', case when p_stars >= coalesce(v_settings.review_link_min_stars, 5)
                              then nullif(btrim(v_settings.google_review_url), '') end
  );
end;
$function$;

-- Reporting only: the customer tapped the Google review button. First tap wins; only after the visit is rated.
create function public.mark_rating_link_google_opened(p_token_hash text)
returns boolean
language sql
security definer
set search_path = public
as $function$
  with u as (
    update public.rating_links l
    set google_opened_at = coalesce(l.google_opened_at, now())
    where l.token_hash = p_token_hash
      and exists (select 1 from public.ratings r where r.visit_id = l.visit_id)
    returning 1
  )
  select exists (select 1 from u);
$function$;

revoke execute on function public.get_rating_link_view(text), public.submit_rating_via_link(text, integer, text),
  public.mark_rating_link_google_opened(text) from public, anon, authenticated;
grant execute on function public.get_rating_link_view(text), public.submit_rating_via_link(text, integer, text),
  public.mark_rating_link_google_opened(text) to service_role;

notify pgrst, 'reload schema';
