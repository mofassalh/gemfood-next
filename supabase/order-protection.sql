-- Gem Food: the database decides prices, totals and points (run once in the Supabase SQL Editor)
--
-- Before: the browser sent the price, the total, the discount and "paid", and the
--         database saved whatever it got. Customers could also add loyalty points
--         to themselves and use up anyone's coupon.
-- After:  every new order is re-priced from the menu, the coupon and the delivery
--         fee are checked here, payment_status starts as 'unpaid' (Stripe will mark
--         it paid later), and points are given only when staff mark an order completed.

begin;

-- 1) Re-price every order a customer places ------------------------------------

create or replace function public.price_new_order() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  line        jsonb;
  opt         jsonb;
  menu        record;
  opt_price   numeric;
  qty         int;
  line_opts   numeric;
  new_items   jsonb := '[]'::jsonb;
  new_opts    jsonb;
  subtotal    numeric := 0;
  with_tax    numeric;
  fee         numeric := 0;
  discount    numeric := 0;
  zip         text;
  zone        record;
  zone_count  int;
  promo       record;
  used        int;
begin
  -- Staff (admin panel) can still enter orders by hand
  if public.is_staff() then
    return new;
  end if;

  if new.items is null or jsonb_typeof(new.items) <> 'array'
     or jsonb_array_length(new.items) = 0 or jsonb_array_length(new.items) > 50 then
    raise exception 'order_items_invalid';
  end if;

  for line in select * from jsonb_array_elements(new.items) loop
    select id, name, price, customizations into menu
      from public.menu_items
     where id::text = line->>'id' and available is not false;
    if not found then
      raise exception 'order_item_unavailable';
    end if;

    qty := coalesce((line->>'quantity')::int, 0);
    if qty < 1 or qty > 50 then
      raise exception 'order_quantity_invalid';
    end if;

    -- Every chosen option must exist on this menu item; its price comes from the menu
    line_opts := 0;
    new_opts := '[]'::jsonb;
    for opt in select * from jsonb_array_elements(coalesce(line->'selectedOptions', '[]'::jsonb)) loop
      select coalesce((o->>'price')::numeric, 0) into opt_price
        from jsonb_array_elements(coalesce(menu.customizations, '[]'::jsonb)) s,
             jsonb_array_elements(coalesce(s->'options', '[]'::jsonb)) o
       where s->>'name' = opt->>'groupName' and o->>'name' = opt->>'optionName'
       limit 1;
      if not found then
        raise exception 'order_option_invalid';
      end if;
      line_opts := line_opts + opt_price;
      new_opts := new_opts || jsonb_build_object(
        'groupName', opt->>'groupName', 'optionName', opt->>'optionName', 'price', opt_price);
    end loop;

    subtotal := subtotal + (menu.price + line_opts) * qty;
    new_items := new_items || jsonb_build_object(
      'id', menu.id, 'name', menu.name, 'price', menu.price, 'quantity', qty,
      'selectedOptions', new_opts, 'optionsPrice', line_opts,
      'lineTotal', round((menu.price + line_opts) * qty, 2));
  end loop;

  -- 7% Florida sales tax (6% state + 1% Pinellas County), same as the cart
  with_tax := round(subtotal + round(subtotal * 0.07, 2), 2);

  -- Delivery: ZIP must be on the zones list (if there is a list), fee from the zone or settings
  if new.order_type = 'delivery' then
    if exists (select 1 from public.settings where key = 'delivery_enabled' and value = 'false') then
      raise exception 'delivery_disabled';
    end if;
    zip := substring(coalesce(new.customer_address, '') from '(\d{5})\s*$');
    select count(*) into zone_count from public.delivery_zones where is_active is not false;
    select * into zone from public.delivery_zones
     where is_active is not false and trim(postcode) = zip limit 1;
    if zone_count > 0 and zone.id is null then
      raise exception 'delivery_zip_not_served';
    end if;
    if zone.id is not null and zone.fee is not null then
      fee := zone.fee;
    else
      select coalesce(nullif(value, '')::numeric, 0) into fee from public.settings where key = 'delivery_fee' limit 1;
      fee := coalesce(fee, 0);
    end if;
  elsif new.order_type is distinct from 'pickup' then
    raise exception 'order_type_invalid';
  end if;

  -- Coupon: checked here, and its use is counted here
  if new.coupon_code is not null and new.coupon_code <> '' then
    new.coupon_code := upper(new.coupon_code);
    select * into promo from public.promotions
     where upper(code) = new.coupon_code and is_active is not false
       and (expires_at is null or expires_at > now())
       and (max_uses is null or coalesce(used_count, 0) < max_uses)
     limit 1;
    if promo.id is null then
      raise exception 'coupon_invalid';
    end if;
    if promo.min_order is not null and with_tax < promo.min_order then
      raise exception 'coupon_min_order';
    end if;
    if promo.max_uses_per_customer is not null then
      used := public.coupon_use_count(new.coupon_code, new.customer_phone);
      if used >= promo.max_uses_per_customer then
        raise exception 'coupon_already_used';
      end if;
    end if;
    if promo.type = 'percent' then
      discount := with_tax * promo.value / 100;
    else
      discount := least(promo.value, with_tax);
    end if;
    update public.promotions set used_count = coalesce(used_count, 0) + 1 where id = promo.id;
  else
    new.coupon_code := null;
  end if;

  new.items := new_items;
  new.delivery_fee := fee;
  new.total := greatest(0, round(with_tax + fee - discount, 2));
  new.status := 'pending';
  new.payment_status := 'unpaid';   -- Stripe marks it 'paid' from the server once connected
  return new;
end;
$$;

drop trigger if exists price_new_order on public.orders;
create trigger price_new_order before insert on public.orders
  for each row execute function public.price_new_order();

-- Coupons are now counted by the order itself; nobody may bump the counter directly
revoke execute on function public.use_promotion(uuid) from anon, authenticated;
create or replace function public.use_promotion(p_id uuid) returns void
language sql security definer set search_path = public as $$
  select null::void;   -- kept only so older pages don't break
$$;
grant execute on function public.use_promotion(uuid) to anon, authenticated;

-- 2) Loyalty points: only given by the database ---------------------------------

drop policy if exists "Customers add own points" on public.loyalty_points;

create or replace function public.award_points() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  per_dollar numeric;
  pts int;
begin
  if new.status = 'completed' and old.status is distinct from 'completed'
     and new.user_id is not null
     and not exists (select 1 from public.loyalty_points where order_id = new.id and type = 'earn') then
    select coalesce(nullif(value, '')::numeric, 1) into per_dollar
      from public.settings where key = 'points_per_dollar' limit 1;
    pts := floor(new.total * coalesce(per_dollar, 1));
    if pts > 0 then
      begin
        insert into public.loyalty_points (user_id, order_id, points, type, description, restaurant_id)
        values (new.user_id, new.id, pts, 'earn',
                'Order ' || new.order_number || ' - earned ' || pts || ' points', new.restaurant_id);
      exception when others then
        null;  -- never block staff from updating an order because of points
      end;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists award_points on public.orders;
create trigger award_points after update of status on public.orders
  for each row execute function public.award_points();

alter table public.orders alter column payment_status set default 'unpaid';
alter table public.orders add column if not exists confirmation_sent_at timestamptz;

commit;

select 'done' as result;
