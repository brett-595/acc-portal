-- ACC Portal: the property manager can reject an application and return it to
-- the homeowner. A new enum value must be committed before it is used, so it
-- has its own migration.
alter type public.application_status add value if not exists 'rejected' after 'info_requested';
