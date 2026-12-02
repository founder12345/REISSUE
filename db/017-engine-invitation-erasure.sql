CREATE FUNCTION reissue_engine.erase_recipient_invitations() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  DELETE FROM reissue_engine.invitations
  WHERE recipient_hash=encode(sha256(convert_to(OLD.email,'UTF8')),'hex');
  RETURN OLD;
END $$;
CREATE INDEX engine_invites_email_hash ON reissue_engine.invitations(recipient_hash);
CREATE TRIGGER engine_erase_recipient_invitations BEFORE DELETE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION reissue_engine.erase_recipient_invitations();
REVOKE EXECUTE ON FUNCTION reissue_engine.erase_recipient_invitations() FROM PUBLIC;
