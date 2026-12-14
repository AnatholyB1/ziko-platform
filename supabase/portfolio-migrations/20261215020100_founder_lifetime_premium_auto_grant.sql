-- Fondateurs (ziko_waitlist_signups.is_founder) : Premium a vie active automatiquement.
--
-- Lancement stores (decembre 2026) : les fondateurs deja inscrits ont ete passes en Premium a vie a la main.
-- Ceux qui n'ont pas encore de compte doivent l'obtenir des la creation de leur profil Ziko, a condition
-- que l'email du compte soit confirme (auth.users.email_confirmed_at) et corresponde a l'email de la
-- waitlist (email_normalized, non anonymise).
--
-- Deux declencheurs, une seule fonction :
--   1. AFTER INSERT sur ziko_user_profiles  -> profil cree pour un compte deja confirme
--      (auth.users est partage entre projets du portfolio : le compte peut exister avant le profil Ziko).
--   2. AFTER UPDATE OF email_confirmed_at sur auth.users -> confirmation posterieure a la creation du profil.
--
-- SECURITY DEFINER : l'UPDATE s'execute en tant que proprietaire, donc ziko_guard_profile_privileged_cols
-- (qui bloque anon/authenticated) laisse passer. Idempotent : ne touche que les profils pas encore a vie.

CREATE OR REPLACE FUNCTION public.ziko_grant_founder_lifetime_premium(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rows integer;
BEGIN
  UPDATE public.ziko_user_profiles p
     SET is_lifetime_premium = true,
         tier = 'premium',
         subscription_tier = 'premium'
    FROM auth.users u
   WHERE p.id = p_user_id
     AND u.id = p.id
     AND u.email_confirmed_at IS NOT NULL
     AND NOT p.is_lifetime_premium
     AND EXISTS (
       SELECT 1 FROM public.ziko_waitlist_signups w
        WHERE w.email_normalized = lower(trim(u.email))
          AND w.is_founder
          AND w.anonymized_at IS NULL
     );
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.ziko_grant_founder_lifetime_premium(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ziko_grant_founder_lifetime_premium(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.ziko_trg_founder_lifetime_on_profile()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM public.ziko_grant_founder_lifetime_premium(NEW.id);
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ziko_trg_founder_lifetime_on_confirm()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.email_confirmed_at IS NOT NULL AND OLD.email_confirmed_at IS NULL THEN
    PERFORM public.ziko_grant_founder_lifetime_premium(NEW.id);
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.ziko_trg_founder_lifetime_on_profile() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ziko_trg_founder_lifetime_on_confirm() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_ziko_founder_lifetime_on_profile ON public.ziko_user_profiles;
CREATE TRIGGER trg_ziko_founder_lifetime_on_profile
  AFTER INSERT ON public.ziko_user_profiles
  FOR EACH ROW EXECUTE FUNCTION public.ziko_trg_founder_lifetime_on_profile();

DROP TRIGGER IF EXISTS ziko_on_auth_user_confirmed_founder ON auth.users;
CREATE TRIGGER ziko_on_auth_user_confirmed_founder
  AFTER UPDATE OF email_confirmed_at ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.ziko_trg_founder_lifetime_on_confirm();
