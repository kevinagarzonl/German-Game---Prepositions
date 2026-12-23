-- User for the API. It can call four functions and nothing else.
-- Its password is set by hand in each environment, never in this file.
revoke execute on all functions in schema app from public;
create role praepo_api login;
grant usage on schema app to praepo_api;
grant execute on function
  app.ingest(uuid, text, jsonb),
  app.count_consent(text, boolean),
  app.forget(uuid),
  app.purge_old()
to praepo_api;
