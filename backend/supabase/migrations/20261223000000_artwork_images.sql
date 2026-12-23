-- More than one photo per work. image_url stays the main photo (catalogue card, labels,
-- link previews); `images` holds extra photos, in order, shown on the lot page.

alter table public.artworks
  add column images text[] not null default '{}'
    check (cardinality(images) <= 12);

grant insert (images) on public.artworks to authenticated;
grant update (images) on public.artworks to authenticated;

create or replace view public.artwork_status
with (security_invoker = true) as
select a.id, a.title, a.artist, a.description, a.medium, a.size, a.image_url,
       a.min_bid, a.step,
       coalesce(a.closes_at, s.closes_at)                    as closes_at,
       s.opens_at,
       top.amount                                            as top_amount,
       top.display_name                                      as top_name,
       coalesce(top.amount + a.step, a.min_bid)              as next_min,
       (select count(*) from public.bids b where b.artwork_id = a.id) as bid_count,
       a.sale_type, a.price, a.sold_at,
       a.quantity, a.sold_count,
       a.images
from public.artworks a
cross join public.settings s
left join lateral (
  select b.amount, b.display_name
  from public.bids b
  where b.artwork_id = a.id
  order by b.amount desc, b.id asc
  limit 1
) top on true
where a.visible;
grant select on public.artwork_status to anon, authenticated;
