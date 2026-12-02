export const TOOL_CLASSES = [
  "read",
  "write-direct",
  "write-metrica",
  "write-webmaster",
  "local-state",
  "crawler",
] as const;

export type ToolClass = (typeof TOOL_CLASSES)[number];

const READ_TOOLS = [
  "yandex_capabilities",
  "yandex_connection_check",
  "direct_ping",
  "direct_get_client",
  "direct_list_campaigns",
  "direct_list_adgroups",
  "direct_list_ads",
  "direct_list_keywords",
  "direct_list_bidmodifiers",
  "direct_get_campaign",
  "direct_get_negatives",
  "direct_get_excluded_sites",
  "direct_get_funds",
  "direct_get_keywordbids",
  "direct_get_sitelinks",
  "direct_get_adextensions",
  "direct_get_adimages",
  "direct_get_creatives",
  "direct_get_vcards",
  "direct_get_negativekeywordsharedsets",
  "direct_get_retargetinglists",
  "direct_get_audiencetargets",
  "direct_get_feeds",
  "direct_get_agencyclients",
  "direct_get_dictionaries",
  "direct_report",
  "direct_report_search_queries",
  "direct_report_breakdown",
  "direct_report_raw",
  "direct_get",
  "metrica_list_counters",
  "metrica_get_counter",
  "metrica_list_goals",
  "metrica_get_goal",
  "metrica_list_grants",
  "metrica_get_grant",
  "metrica_get_report",
  "metrica_get_timeseries",
  "metrica_get_traffic_summary",
  "metrica_get_search_traffic",
  "metrica_get_landing_pages",
  "metrica_get_search_phrases",
  "metrica_get_segment_performance",
  "metrica_compare_segments",
  "metrica_logs_evaluate",
  "metrica_logs_status",
  "metrica_logs_list",
  "metrica_logs_download_part",
  "webmaster_get_user",
  "webmaster_list_hosts",
  "webmaster_get_host",
  "webmaster_get_verification",
  "webmaster_get_summary",
  "webmaster_get_indexing_stats",
  "webmaster_get_search_queries",
  "webmaster_get_query_analytics",
  "webmaster_list_indexing_samples",
  "webmaster_get_search_pages_history",
  "webmaster_get_search_events_history",
  "webmaster_get_query_history",
  "webmaster_get_diagnostics",
  "webmaster_list_sitemaps",
  "webmaster_get_sitemap",
  "webmaster_list_user_sitemaps",
  "webmaster_get_user_sitemap",
  "webmaster_get_recrawl_quota",
  "webmaster_list_recrawl_tasks",
  "webmaster_get_recrawl_task",
  "webmaster_get_sitemap_recrawl_status",
  "seo_find_growth_opportunities",
  "seo_compare_periods",
  "seo_detect_content_decay",
  "seo_analyze_pages",
  "seo_detect_cannibalization",
  "seo_forecast_opportunities",
  "seo_run_site_audit",
  "seo_list_changes",
  "seo_compare_change_crawl",
  "seo_measure_change_metrica",
  "seo_measure_change_webmaster",
  "seo_measure_change_impact",
  "monitor_list_snapshots",
  "monitor_check_alerts",
  "crawler_list_snapshots",
  "crawler_get_snapshot",
  "crawler_compare_snapshots",
  "crawler_detect_regressions",
  "query_intelligence_cluster_queries",
  "query_intelligence_map_pages",
  "wordstat_expand_queries",
  "wordstat_get_demand",
] as const;

const WRITE_DIRECT_TOOLS = [
  "direct_add_campaigns",
  "direct_update_campaigns",
  "direct_add_adgroups",
  "direct_update_adgroups",
  "direct_add_ads",
  "direct_update_ads",
  "direct_add_keywords",
  "direct_update_keywords",
  "direct_add_bidmodifiers",
  "direct_set_bidmodifiers",
  "direct_add_sitelinks",
  "direct_add_adextensions",
  "direct_add_adimages",
  "direct_add_vcards",
  "direct_add_negativekeywordsharedsets",
  "direct_update_negativekeywordsharedsets",
  "direct_add_retargetinglists",
  "direct_update_retargetinglists",
  "direct_add_audiencetargets",
  "direct_set_bids_audiencetargets",
  "direct_add_feeds",
  "direct_update_feeds",
  "direct_set_keywordbids",
  "direct_suspend_campaigns",
  "direct_resume_campaigns",
  "direct_archive_campaigns",
  "direct_unarchive_campaigns",
  "direct_delete_campaigns",
  "direct_delete_adgroups",
  "direct_suspend_ads",
  "direct_resume_ads",
  "direct_archive_ads",
  "direct_unarchive_ads",
  "direct_moderate_ads",
  "direct_delete_ads",
  "direct_suspend_keywords",
  "direct_resume_keywords",
  "direct_delete_keywords",
  "direct_delete_bidmodifiers",
  "direct_delete_sitelinks",
  "direct_delete_adextensions",
  "direct_delete_vcards",
  "direct_delete_negativekeywordsharedsets",
  "direct_delete_retargetinglists",
  "direct_delete_audiencetargets",
  "direct_delete_feeds",
  "direct_set_daily_budget",
  "direct_set_negatives",
  "direct_set_excluded_sites",
  "direct_set_group_negatives",
  "direct_set_regions",
  "direct_set_strategy",
  "direct_rpc",
] as const;

const WRITE_METRICA_TOOLS = [
  "metrica_logs_create",
  "metrica_create_counter",
  "metrica_update_counter",
  "metrica_create_grant",
  "metrica_update_grant",
  "metrica_delete_counter",
  "metrica_delete_grant",
  "metrica_logs_cancel",
  "metrica_logs_clean",
] as const;

const WRITE_WEBMASTER_TOOLS = [
  "webmaster_add_host",
  "webmaster_request_verification",
  "webmaster_add_user_sitemap",
  "webmaster_request_recrawl",
  "webmaster_request_sitemap_recrawl",
  "webmaster_delete_host",
  "webmaster_delete_user_sitemap",
] as const;

const LOCAL_STATE_TOOLS = [
  "monitor_capture_snapshot",
  "crawler_save_snapshot",
  "seo_record_change",
  "seo_ingest_action_signals",
  "crawler_cleanup_history",
] as const;

const CRAWLER_TOOLS = [
  "crawler_audit_site",
  "crawler_reconcile_yandex_index",
  "crawler_analyze_internal_links",
  "query_intelligence_find_content_gaps",
  "query_intelligence_generate_content_brief",
] as const;

function buildClassification(
  groups: ReadonlyArray<readonly [ToolClass, readonly string[]]>,
): Record<string, ToolClass> {
  const classification: Record<string, ToolClass> = {};
  for (const [toolClass, names] of groups) {
    for (const name of names) {
      if (classification[name]) {
        throw new Error(`Tool ${name} is classified more than once`);
      }
      classification[name] = toolClass;
    }
  }
  return classification;
}

export const TOOL_CLASSIFICATION: Record<string, ToolClass> = buildClassification([
  ["read", READ_TOOLS],
  ["write-direct", WRITE_DIRECT_TOOLS],
  ["write-metrica", WRITE_METRICA_TOOLS],
  ["write-webmaster", WRITE_WEBMASTER_TOOLS],
  ["local-state", LOCAL_STATE_TOOLS],
  ["crawler", CRAWLER_TOOLS],
]);

export function classifyTool(name: string): ToolClass {
  const toolClass = TOOL_CLASSIFICATION[name];
  if (!toolClass) {
    throw new Error(
      `Tool "${name}" is not classified. Add it to src/tools/classification.ts before registering it.`,
    );
  }
  return toolClass;
}
