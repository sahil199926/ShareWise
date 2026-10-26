begin;

-- Keep the existing cron command and credentials, but run it only at 09:00 IST.
-- The job may not exist in development databases where the manual setup has
-- not been run, so only reschedule an existing job.
do $$
declare
  existing_command text;
begin
  if to_regclass('cron.job') is null then return; end if;

  execute 'select command from cron.job where jobname = $1'
    into existing_command using 'daily-debt-reminder';
  if existing_command is null then return; end if;

  execute 'select cron.unschedule(jobid) from cron.job where jobname = $1'
    using 'daily-debt-reminder';
  execute 'select cron.schedule($1, $2, $3)'
    using 'daily-debt-reminder', '30 3 * * *', existing_command;
end;
$$;

commit;
