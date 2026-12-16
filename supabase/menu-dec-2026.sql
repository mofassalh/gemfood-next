-- Gem Food: match the printed menu (December 2026). Safe to run more than once.
begin;
update public.menu_items set name = 'Halal Gem Chicken Platter' where name in ('Halal Gen Chicken Platter', 'Halal Gem Chicken Platter');
update public.menu_items set name = 'Chicken Shawarma' where name in ('Chicken Shawarma Wrap', 'Chicken Shawarma');
update public.menu_items set description = coalesce(nullif(description, ''), '8 pc shrimp, rice and salad') where name = 'Seafood Platter';
-- Featured favourites on the printed menu = Popular on the site
update public.menu_items set is_popular = name in
  ('Chicken Biryani', 'Butter Chicken', 'Party Wings', 'Chicken Philly', 'Chicken Shawarma', 'Cheeseburger', 'Catfish');
commit;
select name, price, category, is_popular from public.menu_items order by category_sort_order, sort_order;
