-- Renommer une conversation IA ne doit pas la faire remonter dans l'historique.
--
-- Avant : trg_conversations_updated met updated_at a now() a chaque UPDATE, donc un simple changement
-- de titre (renommage, titre automatique) deplacait la conversation et changeait son heure affichee.
-- Apres : le declencheur ne s'execute plus quand le titre change. Les autres mises a jour (activite,
-- plugin_context) gardent le comportement actuel. Le titre automatique du premier message fixe deja
-- updated_at explicitement cote API.
--
-- Rejouable : DROP IF EXISTS puis CREATE.

DROP TRIGGER IF EXISTS trg_conversations_updated ON public.ziko_ai_conversations;

CREATE TRIGGER trg_conversations_updated
  BEFORE UPDATE ON public.ziko_ai_conversations
  FOR EACH ROW
  WHEN (OLD.title IS NOT DISTINCT FROM NEW.title)
  EXECUTE FUNCTION ziko_handle_updated_at();
