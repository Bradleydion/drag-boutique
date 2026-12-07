-- Shop listing photos. Each seller can only upload/change/delete files in a
-- folder named after their own user id: listing-photos/<auth.uid()>/<file>.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('listing-photos', 'listing-photos', true, 10485760, array['image/jpeg','image/png','image/heic','image/webp'])
on conflict (id) do nothing;

create policy "Public read listing photos" on storage.objects for select to public
  using (bucket_id = 'listing-photos');
create policy "Sellers upload own listing photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'listing-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Sellers update own listing photos" on storage.objects for update to authenticated
  using (bucket_id = 'listing-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Sellers delete own listing photos" on storage.objects for delete to authenticated
  using (bucket_id = 'listing-photos' and (storage.foldername(name))[1] = auth.uid()::text);
