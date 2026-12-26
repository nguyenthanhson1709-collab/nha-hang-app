-- Rechnung zu einem bereits an der Kasse bezahlten Bon (Gast > 250 € braucht eine Rechnung mit Name/Anschrift).
-- kasse_paid: null = normale Rechnung; 'bar' | 'karte' = an der Kasse bezahlt (kein Zahlungsziel, kein QR).
alter table public.nh_invoices add column if not exists kasse_paid text check (kasse_paid in ('bar', 'karte'));
alter table public.nh_invoices add column if not exists kasse_receipt text;

-- Nach dem Abschluss dürfen beide Felder nicht mehr geändert werden (GoBD)
create or replace function public.nh_inv_protect_kasse() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.invoice_number is not null and (new.kasse_paid is distinct from old.kasse_paid or new.kasse_receipt is distinct from old.kasse_receipt) then
    raise exception 'Finalisierte Rechnungen können nicht geändert werden';
  end if;
  return new;
end $$;
revoke execute on function public.nh_inv_protect_kasse() from public, anon, authenticated;

do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'nh_invoices_protect_kasse') then
    create trigger nh_invoices_protect_kasse before update on public.nh_invoices for each row execute function public.nh_inv_protect_kasse();
  end if;
end $$;
