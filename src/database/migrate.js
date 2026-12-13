import {getMigrationPool} from './migration-pool.js';
import {config} from '../config/env.js';
import {assertMigrationAllowed} from './migration-guard.js';
import {readFile,readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createHash} from 'node:crypto';

const here=path.dirname(fileURLToPath(import.meta.url));
const LOCK_NAME='ustore_telegram_bot_schema_migrations';
const splitSql=sql=>sql.split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean);

import {assertMigrationHistoryIntegrity} from './migration-integrity.js';
import {releaseMigrationConnection} from './migration-lock.js';

async function hasIndex(connection,table,index){
  const [[row]]=await connection.execute(
    'SELECT COUNT(*) AS total FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=?',
    [table,index]
  );
  return Number(row.total)>0;
}
async function hasColumn(connection,table,column){
  const [[row]]=await connection.execute(
    'SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?',
    [table,column]
  );
  return Number(row.total)>0;
}
async function getColumnDefinition(connection,table,column){
  const [[row]]=await connection.execute(
    'SELECT COLUMN_TYPE,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?',
    [table,column]
  );
  return row||null;
}
async function hasNullableBigintColumn(connection,table,column){
  const [[row]]=await connection.execute(
    'SELECT COLUMN_TYPE,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?',
    [table,column]
  );
  if(!row)return false;
  if(String(row.COLUMN_TYPE).toLowerCase()!=='bigint'||row.IS_NULLABLE!=='YES'){
    throw new Error(`Incompatible existing schema for ${table}.${column}; expected nullable BIGINT. Inspect before migration recovery.`);
  }
  return true;
}
async function hasNullableVarcharColumn(connection,table,column,length){
  const [[row]]=await connection.execute(
    'SELECT COLUMN_TYPE,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?',
    [table,column]
  );
  if(!row)return false;
  if(String(row.COLUMN_TYPE).toLowerCase()!==`varchar(${length})`||row.IS_NULLABLE!=='YES'){
    throw new Error(`Incompatible existing schema for ${table}.${column}; expected nullable VARCHAR(${length}). Inspect before migration recovery.`);
  }
  return true;
}
async function hasForeignKey(connection,table,constraint){
  const [[row]]=await connection.execute(
    'SELECT COUNT(*) AS total FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME=? AND CONSTRAINT_NAME=?',
    [table,constraint]
  );
  return Number(row.total)>0;
}
async function hasCheckConstraint(connection,table,constraint){
  const [[row]]=await connection.execute(
    "SELECT COUNT(*) AS total FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME=? AND CONSTRAINT_NAME=? AND CONSTRAINT_TYPE='CHECK'",
    [table,constraint]
  );
  return Number(row.total)>0;
}
async function hasDiscountAmountColumns(connection){
  const legacyNames=['purchase_amount_toman','fixed_discount_toman','discount_amount_toman','final_amount_toman'];
  const rialNames=['purchase_amount_rial','fixed_discount_rial','discount_amount_rial','final_amount_rial'];
  const [legacy,rial]=await Promise.all([
    Promise.all(legacyNames.map(column=>hasColumn(connection,'campaign_discount_redemptions',column))),
    Promise.all(rialNames.map(column=>hasColumn(connection,'campaign_discount_redemptions',column)))
  ]);
  if(legacy.every(Boolean)||rial.every(Boolean))return true;
  if(legacy.every(value=>!value)&&rial.every(value=>!value))return false;
  throw new Error('Partial or incompatible discount amount columns detected. Inspect campaign_discount_redemptions before migration recovery.');
}
async function hasTable(connection,table){
  const [[row]]=await connection.execute(
    'SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?',
    [table]
  );
  return Number(row.total)>0;
}
async function hasAppendOnlyAuditTrigger(connection,trigger,event){
  const [[row]]=await connection.execute(
    'SELECT EVENT_OBJECT_TABLE,EVENT_MANIPULATION,ACTION_TIMING,ACTION_STATEMENT FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND TRIGGER_NAME=?',
    [trigger]
  );
  if(!row)return false;
  const statement=String(row.ACTION_STATEMENT||'').replace(/\s+/g,' ').toUpperCase();
  if(row.EVENT_OBJECT_TABLE!=='admin_audit_log'||row.EVENT_MANIPULATION!==event||row.ACTION_TIMING!=='BEFORE'||statement!=="SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ADMIN_AUDIT_LOG IS APPEND-ONLY'"){
    throw new Error('Incompatible existing audit trigger '+trigger+'. Inspect before migration recovery.');
  }
  return true;
}

// These guards make replay safe if MySQL committed DDL but the process stopped
// before schema_migrations could record the completed migration.
async function allSchemaChecks(connection,checks,message){
  const results=await Promise.all(checks);
  if(results.every(Boolean)) return true;
  if(results.some(Boolean)) throw new Error(message);
  return false;
}

export async function assertPaidCodeQuantityBackfillSafe(connection){
  const [[ambiguous]]=await connection.execute(
    "SELECT e.id,COUNT(o.id) AS order_count FROM campaign_entries e JOIN payment_orders o ON o.campaign_entry_id=e.id GROUP BY e.id HAVING COUNT(o.id)>1 LIMIT 1"
  );
  if(ambiguous)throw new Error('Ambiguous legacy payment orders for campaign entry '+ambiguous.id+'; reconcile order-to-code history before paid code quantity migration.');
  const [[missingCodes]]=await connection.execute(
    "SELECT o.id FROM payment_orders o WHERE o.status='approved' AND NOT EXISTS (SELECT 1 FROM campaign_codes cc WHERE cc.campaign_entry_id=o.campaign_entry_id) LIMIT 1"
  );
  if(missingCodes)throw new Error('Approved legacy payment order '+missingCodes.id+' has no issued codes; reconcile it before paid code quantity migration.');
}
async function migrationStatementAlreadyApplied(connection,file,index){
  if(file==='20261213_001_campaign_code_generation_mode.sql'){
    if(index===0){
      const [[column]]=await connection.execute(
        "SELECT COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaigns' AND COLUMN_NAME='code_generation_mode'"
      );
      if(!column)return false;
      if(String(column.COLUMN_TYPE).toLowerCase()==="enum('random_sequential','sequential')"&&column.IS_NULLABLE==='NO'&&String(column.COLUMN_DEFAULT)==='random_sequential')return true;
      throw new Error('Unexpected campaigns.code_generation_mode schema; inspect campaigns before migration recovery.');
    }
    if(index===1){
      const [[step]]=await connection.execute(
        "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_wizards' AND COLUMN_NAME='step'"
      );
      const type=String(step?.COLUMN_TYPE||'');
      const required=['select_type','title','description','poster','prize_title','prize_description','prize_value','starts_at','ends_at','draw_at','terms','capacity','codes','price','payment_methods','confirm','payment_settings','payment_reject','draw_publication_reference','draw_publication_confirm','campaign_edit_value'];
      const allLegacyStepsPresent=required.every(value=>type.includes("'"+value+"'"));
      if(!allLegacyStepsPresent)throw new Error('Incompatible admin_wizards.step enum before campaign code-generation migration. Inspect the enum before migration recovery.');
      if(type.includes("'code_generation_mode'"))return true;
      return false;
    }
    throw new Error('Unexpected statement index in 20261213_001_campaign_code_generation_mode.sql.');
  }
  if(file==='20261210_001_discount_amounts_use_rials.sql'){
    if(index!==0)throw new Error('Unexpected statement index in 20261210_001_discount_amounts_use_rials.sql.');
    const legacyColumns=['purchase_amount_toman','fixed_discount_toman','discount_amount_toman','final_amount_toman'];
    const rialColumns=['purchase_amount_rial','fixed_discount_rial','discount_amount_rial','final_amount_rial'];
    const [legacy,rial]=await Promise.all([
      Promise.all(legacyColumns.map(column=>hasColumn(connection,'campaign_discount_redemptions',column))),
      Promise.all(rialColumns.map(column=>hasColumn(connection,'campaign_discount_redemptions',column)))
    ]);
    if(rial.every(Boolean)&&legacy.every(value=>!value))return true;
    if(legacy.every(Boolean)&&rial.every(value=>!value))return false;
    throw new Error('Partial or incompatible discount amount column rename detected. Inspect campaign_discount_redemptions before migration recovery.');
  }
  if(file==='20261209_001_configurable_discount_product_groups.sql'){
    if(index===0){
      if(!await hasTable(connection,'discount_product_groups'))return false;
      const checks=await Promise.all([
        hasColumn(connection,'discount_product_groups','group_key'),
        hasColumn(connection,'discount_product_groups','name'),
        hasColumn(connection,'discount_product_groups','status'),
        hasColumn(connection,'discount_product_groups','created_by'),
        hasColumn(connection,'discount_product_groups','created_at'),
        hasColumn(connection,'discount_product_groups','updated_at'),
        hasIndex(connection,'discount_product_groups','PRIMARY'),
        hasIndex(connection,'discount_product_groups','uq_discount_product_group_key'),
        hasIndex(connection,'discount_product_groups','uq_discount_product_group_name')
      ]);
      if(checks.every(Boolean))return true;
      throw new Error('Incompatible or partial discount_product_groups table exists. Inspect it before migration recovery.');
    }
    if(index===1)return false; // Seed inserts are idempotent and preserve the two legacy group IDs.
    if(index===2)return false; // Only legacy JSON keys are transformed; replay becomes a no-op.
    if(index===3)return false; // Only legacy JSON keys are transformed; replay becomes a no-op.
    if(index===4){
      const [column,indexExists]=await Promise.all([
        getColumnDefinition(connection,'campaign_discount_codes','selected_product_group_id'),
        hasIndex(connection,'campaign_discount_codes','idx_discount_code_selected_group')
      ]);
      if(!column&&!indexExists)return false;
      if(column&&indexExists&&String(column.COLUMN_TYPE).toLowerCase()==='bigint unsigned'&&column.IS_NULLABLE==='YES')return true;
      throw new Error('Partial or incompatible selected_product_group_id schema detected. Inspect campaign_discount_codes before migration recovery.');
    }
    if(index===5)return false; // NULL-only group backfill is safe to replay.
    if(index===6){
      const [labelColumn,groupColumn]=await Promise.all([
        getColumnDefinition(connection,'campaign_discount_redemptions','product_group'),
        getColumnDefinition(connection,'campaign_discount_redemptions','product_group_id')
      ]);
      const legacyLabel=labelColumn&&String(labelColumn.COLUMN_TYPE).toLowerCase()==="enum('phone','accessories')"&&labelColumn.IS_NULLABLE==='NO';
      if(legacyLabel&&!groupColumn)return false;
      const labelReady=labelColumn&&String(labelColumn.COLUMN_TYPE).toLowerCase()==='varchar(100)'&&labelColumn.IS_NULLABLE==='NO';
      // This statement is already complete in the final schema even after the later NOT NULL step has run.
      const groupReady=groupColumn&&String(groupColumn.COLUMN_TYPE).toLowerCase()==='bigint unsigned';
      if(labelReady&&groupReady)return true;
      throw new Error('Partial or incompatible product_group/product_group_id schema detected. Inspect campaign_discount_redemptions before migration recovery.');
    }
    if(index===7)return false; // Legacy-key backfill is NULL-safe and idempotent.
    if(index===8){
      const [column,indexExists]=await Promise.all([
        getColumnDefinition(connection,'campaign_discount_redemptions','product_group_id'),
        hasIndex(connection,'campaign_discount_redemptions','idx_discount_redemption_product_group')
      ]);
      if(!column&&!indexExists)return false;
      if(column&&indexExists&&String(column.COLUMN_TYPE).toLowerCase()==='bigint unsigned'&&column.IS_NULLABLE==='NO')return true;
      if(column&&String(column.COLUMN_TYPE).toLowerCase()==='bigint unsigned'&&column.IS_NULLABLE==='YES'&&!indexExists)return false;
      throw new Error('Partial or incompatible redemption product-group index/schema detected. Inspect campaign_discount_redemptions before migration recovery.');
    }
    if(index===9)return hasForeignKey(connection,'campaign_discount_codes','fk_discount_code_selected_product_group');
    if(index===10)return hasForeignKey(connection,'campaign_discount_redemptions','fk_discount_redemption_product_group');
    if(index===11){
      const [[step]]=await connection.execute("SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='discount_admin_sessions' AND COLUMN_NAME='step'");
      const type=String(step?.COLUMN_TYPE||'');
      const required=['group_manage','group_name','group_rename'];
      const present=required.filter(value=>type.includes("'"+value+"'"));
      if(present.length===required.length)return true;
      if(present.length===0)return false;
      throw new Error('Partial discount_admin_sessions.step enum detected. Inspect the enum before migration recovery.');
    }
    throw new Error('Unexpected statement index in 20261209_001_configurable_discount_product_groups.sql.');
  }
  if(file==='20261208_001_remove_privacy_consent.sql'){
    if(index!==0)throw new Error('Unexpected statement index in 20261208_001_remove_privacy_consent.sql.');
    const [version,accepted,indexExists]=await Promise.all([
      hasColumn(connection,'participants','privacy_consent_version'),
      hasColumn(connection,'participants','privacy_consent_at'),
      hasIndex(connection,'participants','idx_participant_privacy_consent')
    ]);
    if(!version&&!accepted&&!indexExists)return true;
    if(version&&accepted&&indexExists)return false;
    throw new Error('Partial legacy privacy-consent schema detected. Inspect participants before migration recovery.');
  }
  if(file==='20261208_002_campaign_profile_requirements.sql'){
    if(index===0){
      const [dob,nationalId,nationalIndex]=await Promise.all([
        hasColumn(connection,'participants','date_of_birth'),
        hasColumn(connection,'participants','national_id'),
        hasIndex(connection,'participants','uq_participant_national_id')
      ]);
      if(!dob&&!nationalId&&!nationalIndex)return false;
      if(dob&&nationalId&&nationalIndex)return true;
      throw new Error('Partial participant profile-requirements schema detected. Inspect participants before migration recovery.');
    }
    if(index===1){
      const [dob,nationalId]=await Promise.all([
        hasColumn(connection,'campaigns','require_date_of_birth'),
        hasColumn(connection,'campaigns','require_national_id')
      ]);
      if(!dob&&!nationalId)return false;
      if(dob&&nationalId)return true;
      throw new Error('Partial campaign profile-requirements flags detected. Inspect campaigns before migration recovery.');
    }
    if(index===2){
      const [[column]]=await connection.execute(
        'SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?',
        ['campaign_entries','status']
      );
      const hasSnapshot=await hasColumn(connection,'campaign_entries','required_profile_fields');
      const hasState=String(column?.COLUMN_TYPE||'').includes("'pending_profile'");
      if(!hasSnapshot&&!hasState)return false;
      if(hasSnapshot&&hasState)return true;
      throw new Error('Partial campaign-entry profile state detected. Inspect campaign_entries before migration recovery.');
    }
    if(index===3){
      const hasState=await hasColumn(connection,'payment_orders','code_issuance_status');
      return hasState;
    }
    if(index===4)return false; // Idempotent backfill for already-approved legacy orders.
    if(index===5){
      const [column,indexExists,fk]=await Promise.all([
        hasColumn(connection,'campaign_codes','payment_order_id'),
        hasIndex(connection,'campaign_codes','idx_campaign_code_payment_order'),
        hasForeignKey(connection,'campaign_codes','fk_campaign_code_payment_order')
      ]);
      if(!column&&!indexExists&&!fk)return false;
      if(column&&indexExists&&fk)return true;
      throw new Error('Partial campaign-code order attribution detected. Inspect campaign_codes before migration recovery.');
    }
    if(index===6){
      const checks=[
        hasTable(connection,'payment_order_code_exceptions'),
        hasColumn(connection,'payment_order_code_exceptions','campaign_id'),
        hasColumn(connection,'payment_order_code_exceptions','admin_telegram_id'),
        hasColumn(connection,'payment_order_code_exceptions','reason'),
        hasIndex(connection,'payment_order_code_exceptions','idx_payment_code_exception_campaign'),
        hasForeignKey(connection,'payment_order_code_exceptions','fk_payment_code_exception_order'),
        hasForeignKey(connection,'payment_order_code_exceptions','fk_payment_code_exception_campaign')
      ];
      return allSchemaChecks(connection,checks,'Incompatible or partial payment_order_code_exceptions schema. Inspect before migration recovery.');
    }
    if(index===7){
      const checks=[
        hasTable(connection,'participant_profile_requirement_sessions'),
        hasColumn(connection,'participant_profile_requirement_sessions','step'),
        hasColumn(connection,'participant_profile_requirement_sessions','last_update_id'),
        hasColumn(connection,'participant_profile_requirement_sessions','updated_at'),
        hasIndex(connection,'participant_profile_requirement_sessions','idx_profile_requirement_session_updated')
      ];
      return allSchemaChecks(connection,checks,'Incompatible or partial participant_profile_requirement_sessions schema. Inspect before migration recovery.');
    }
    if(index===8){
      const [[column]]=await connection.execute(
        'SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?',
        ['profile_change_sessions','step']
      );
      const type=String(column?.COLUMN_TYPE||'');
      if(!type)return false;
      if(type.includes("'date_of_birth'")&&type.includes("'national_id'"))return true;
      if(!type.includes("'date_of_birth'")&&!type.includes("'national_id'"))return false;
      throw new Error('Partial profile-change session enum detected. Inspect profile_change_sessions before migration recovery.');
    }
    if(index===9){
      const hasPrevious=await hasColumn(connection,'profile_change_requests','previous_profile');
      if(hasPrevious)return true;
      const [[downstreamMigration]]=await connection.execute(
        'SELECT COUNT(*) AS total FROM schema_migrations WHERE version=?',
        ['20261209_002_profile_change_request_value_retention.sql']
      );
      if(Number(downstreamMigration.total)>0)return true;
      return false;
    }
    throw new Error('Unexpected statement index in 20261208_002_campaign_profile_requirements.sql.');
  }
  if(file==='20261209_002_profile_change_request_value_retention.sql'){
    if(index===0)return false; // Metadata-only rewrite is idempotent and can be replayed.
    if(index===1)return !(await hasColumn(connection,'profile_change_requests','previous_profile'));
    throw new Error('Unexpected statement index in 20261209_002_profile_change_request_value_retention.sql.');
  }
  if(file==='20261207_001_campaign_marketing_discounts.sql'){
    const checks=[
      [
        hasTable(connection,'campaign_broadcast_targets'),
        hasColumn(connection,'campaign_broadcast_targets','campaign_id'),
        hasColumn(connection,'campaign_broadcast_targets','audience_scope'),
        hasColumn(connection,'campaign_broadcast_targets','message_kind'),
        hasColumn(connection,'campaign_broadcast_targets','scheduled_at'),
        hasForeignKey(connection,'campaign_broadcast_targets','fk_campaign_broadcast_target_job'),
        hasForeignKey(connection,'campaign_broadcast_targets','fk_campaign_broadcast_target_campaign'),
        hasIndex(connection,'campaign_broadcast_targets','idx_campaign_broadcast_target_schedule')
      ],
      [
        hasTable(connection,'campaign_broadcast_admin_sessions'),
        hasColumn(connection,'campaign_broadcast_admin_sessions','step'),
        hasColumn(connection,'campaign_broadcast_admin_sessions','message_kind'),
        hasColumn(connection,'campaign_broadcast_admin_sessions','last_update_id'),
        hasIndex(connection,'campaign_broadcast_admin_sessions','idx_campaign_broadcast_admin_session_updated')
      ],
      [
        hasTable(connection,'campaign_discount_offers'),
        hasColumn(connection,'campaign_discount_offers','rules_json'),
        hasColumn(connection,'campaign_discount_offers','expires_at'),
        hasIndex(connection,'campaign_discount_offers','uq_campaign_discount_offer_campaign'),
        hasForeignKey(connection,'campaign_discount_offers','fk_campaign_discount_offer_campaign')
      ],
      [
        hasTable(connection,'campaign_discount_codes'),
        hasColumn(connection,'campaign_discount_codes','rules_snapshot'),
        hasColumn(connection,'campaign_discount_codes','reserved_until'),
        hasIndex(connection,'campaign_discount_codes','uq_campaign_discount_code'),
        hasIndex(connection,'campaign_discount_codes','uq_campaign_discount_offer_participant'),
        hasForeignKey(connection,'campaign_discount_codes','fk_campaign_discount_code_offer'),
        hasForeignKey(connection,'campaign_discount_codes','fk_campaign_discount_code_campaign'),
        hasForeignKey(connection,'campaign_discount_codes','fk_campaign_discount_code_participant')
      ],
      [
        hasTable(connection,'campaign_discount_offer_recipients'),
        hasColumn(connection,'campaign_discount_offer_recipients','chat_id'),
        hasColumn(connection,'campaign_discount_offer_recipients','status'),
        hasIndex(connection,'campaign_discount_offer_recipients','uq_discount_offer_recipient'),
        hasForeignKey(connection,'campaign_discount_offer_recipients','fk_discount_offer_recipient_offer'),
        hasForeignKey(connection,'campaign_discount_offer_recipients','fk_discount_offer_recipient_participant'),
        hasForeignKey(connection,'campaign_discount_offer_recipients','fk_discount_offer_recipient_code')
      ],
      [
        hasTable(connection,'campaign_discount_redemptions'),
        hasDiscountAmountColumns(connection),
        hasColumn(connection,'campaign_discount_redemptions','confirmation_expires_at'),
        hasIndex(connection,'campaign_discount_redemptions','idx_discount_redemption_code_status'),
        hasForeignKey(connection,'campaign_discount_redemptions','fk_discount_redemption_code')
      ],
      [
        hasTable(connection,'discount_admin_sessions'),
        hasColumn(connection,'discount_admin_sessions','step'),
        hasColumn(connection,'discount_admin_sessions','payload'),
        hasColumn(connection,'discount_admin_sessions','last_update_id'),
        hasIndex(connection,'discount_admin_sessions','idx_discount_admin_session_updated')
      ]
    ];
    if(index<0||index>=checks.length)throw new Error('Unexpected statement index in 20261207_001_campaign_marketing_discounts.sql.');
    return allSchemaChecks(connection,checks[index],'Incompatible or partial schema in 20261207_001_campaign_marketing_discounts.sql statement '+(index+1)+'. Inspect the affected table before migration recovery.');
  }
  if(file==='20261203_003_broadcast_admin_sessions.sql'){
    if(index!==0)throw new Error('Unexpected statement index in 20261203_003_broadcast_admin_sessions.sql.');
    return allSchemaChecks(connection,[
      hasTable(connection,'broadcast_admin_sessions'),
      hasColumn(connection,'broadcast_admin_sessions','mode'),
      hasColumn(connection,'broadcast_admin_sessions','last_update_id'),
      hasIndex(connection,'broadcast_admin_sessions','idx_broadcast_admin_session_updated')
    ],'Incompatible or partial broadcast_admin_sessions schema. Inspect before migration recovery.');
  }
  if(file==='20261203_002_custom_button_admin_sessions.sql'){
    if(index!==0)throw new Error('Unexpected statement index in 20261203_002_custom_button_admin_sessions.sql.');
    return allSchemaChecks(connection,[
      hasTable(connection,'bot_menu_button_admin_sessions'),
      hasColumn(connection,'bot_menu_button_admin_sessions','step'),
      hasColumn(connection,'bot_menu_button_admin_sessions','button_id'),
      hasColumn(connection,'bot_menu_button_admin_sessions','payload'),
      hasColumn(connection,'bot_menu_button_admin_sessions','last_update_id'),
      hasIndex(connection,'bot_menu_button_admin_sessions','idx_bot_menu_button_session_updated'),
      hasForeignKey(connection,'bot_menu_button_admin_sessions','fk_bot_menu_button_session_button')
    ],'Incompatible or partial bot_menu_button_admin_sessions schema. Inspect before migration recovery.');
  }
  if(file==='20261203_001_admin_engagement_tools.sql'){
    if(index===0)return allSchemaChecks(connection,[
      hasTable(connection,'bot_menu_buttons'),
      hasColumn(connection,'bot_menu_buttons','title'),
      hasColumn(connection,'bot_menu_buttons','response_text'),
      hasColumn(connection,'bot_menu_buttons','is_active'),
      hasColumn(connection,'bot_menu_buttons','display_order'),
      hasIndex(connection,'bot_menu_buttons','idx_bot_menu_buttons_active_order')
    ],'Incompatible or partial bot_menu_buttons schema. Inspect before migration recovery.');
    if(index===1)return allSchemaChecks(connection,[
      hasTable(connection,'broadcast_jobs'),
      hasColumn(connection,'broadcast_jobs','mode'),
      hasColumn(connection,'broadcast_jobs','source_chat_id'),
      hasColumn(connection,'broadcast_jobs','source_message_id'),
      hasColumn(connection,'broadcast_jobs','status'),
      hasIndex(connection,'broadcast_jobs','idx_broadcast_jobs_status_created')
    ],'Incompatible or partial broadcast_jobs schema. Inspect before migration recovery.');
    if(index===2)return allSchemaChecks(connection,[
      hasTable(connection,'broadcast_recipients'),
      hasColumn(connection,'broadcast_recipients','job_id'),
      hasColumn(connection,'broadcast_recipients','chat_id'),
      hasColumn(connection,'broadcast_recipients','status'),
      hasColumn(connection,'broadcast_recipients','lease_token'),
      hasIndex(connection,'broadcast_recipients','uq_broadcast_recipient'),
      hasIndex(connection,'broadcast_recipients','idx_broadcast_recipient_delivery'),
      hasForeignKey(connection,'broadcast_recipients','fk_broadcast_recipient_job')
    ],'Incompatible or partial broadcast_recipients schema. Inspect before migration recovery.');
    throw new Error('Unexpected statement index in 20261203_001_admin_engagement_tools.sql.');
  }
  if(file==='20261202_001_payment_card_posters.sql'){
    if(index===0)return hasNullableVarcharColumn(connection,'payment_bank_cards','poster_file_id',1024);
    if(index===1)return hasNullableVarcharColumn(connection,'payment_orders','card_poster_file_id',1024);
    throw new Error('Unexpected statement index in 20261202_001_payment_card_posters.sql.');
  }
  if(file==='20261124_003_registration_session_replay.sql'){
    if(index===0)return hasNullableBigintColumn(connection,'telegram_user_sessions','last_update_id');
    if(index===1)return false; // Clear pre-cursor registration sessions after adding the replay cursor.
    throw new Error('Unexpected statement index in 20261124_003_registration_session_replay.sql.');
  }
  if(file==='20261124_004_admin_wizard_replay.sql'){
    if(index===0)return hasNullableBigintColumn(connection,'admin_wizards','last_update_id');
    if(index===1)return hasNullableBigintColumn(connection,'payment_card_admin_sessions','last_update_id');
    if(index===2)return hasNullableBigintColumn(connection,'admin_role_sessions','last_update_id');
    if(index===3)return false; // Clear pre-cursor campaign admin wizards.
    if(index===4)return false; // Clear pre-cursor payment-card admin sessions.
    if(index===5)return false; // Clear pre-cursor one-shot role sessions.
    throw new Error('Unexpected statement index in 20261124_004_admin_wizard_replay.sql.');
  }
  if(file==='20261125_001_support_reply_replay.sql'){
    if(index===0)return false;
    if(index===1)return hasNullableBigintColumn(connection,'support_sessions','last_update_id');
    throw new Error('Unexpected statement index in 20261125_001_support_reply_replay.sql.');
  }
  if(file==='20261125_002_admin_search_replay.sql'){
    if(index===0)return hasNullableBigintColumn(connection,'admin_search_sessions','last_update_id');
    if(index===1)return hasNullableBigintColumn(connection,'payment_admin_sessions','last_update_id');
    throw new Error('Unexpected statement index in 20261125_002_admin_search_replay.sql.');
  }
  if(file==='20261125_003_participant_session_replay.sql'){
    if(index===0)return false; // Clear pre-cursor participant support sessions; they cannot be safely replay-guarded.
    if(index===1)return hasNullableBigintColumn(connection,'profile_change_sessions','last_update_id');
    if(index===2)return false; // Clear pre-cursor profile sessions after adding the cursor.
    throw new Error('Unexpected statement index in 20261125_003_participant_session_replay.sql.');
  }
  if(file==='20261125_004_admin_audit_append_only.sql'){
    if(index===0)return hasAppendOnlyAuditTrigger(connection,'trg_admin_audit_log_no_update','UPDATE');
    if(index===1)return hasAppendOnlyAuditTrigger(connection,'trg_admin_audit_log_no_delete','DELETE');
    throw new Error('Unexpected statement index in 20261125_004_admin_audit_append_only.sql.');
  }
  if(file==='20261124_002_privacy_consent.sql'&&index===0){
    return allSchemaChecks(connection,[
      hasColumn(connection,'participants','privacy_consent_version'),
      hasColumn(connection,'participants','privacy_consent_at'),
      hasIndex(connection,'participants','idx_participant_privacy_consent')
    ],'Partial DDL detected in 20261124_002_privacy_consent.sql. Inspect participants before repair.');
  }
  if(file==='20261124_001_admin_action_idempotency.sql'&&index===0){
    if(!await hasTable(connection,'admin_action_idempotency'))return false;
    return allSchemaChecks(connection,[
      hasColumn(connection,'admin_action_idempotency','idempotency_key'),
      hasColumn(connection,'admin_action_idempotency','action_type'),
      hasColumn(connection,'admin_action_idempotency','actor_telegram_id'),
      hasColumn(connection,'admin_action_idempotency','entity_id'),
      hasColumn(connection,'admin_action_idempotency','created_at'),
      hasIndex(connection,'admin_action_idempotency','PRIMARY'),
      hasIndex(connection,'admin_action_idempotency','idx_admin_action_idempotency_created')
    ],'An incompatible admin_action_idempotency table already exists. Inspect its schema before migration recovery.');
  }
  if(file==='20261114_001_payment_expiry_reference.sql'){
    if(index===0){
      const [[status]]=await connection.execute("SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='payment_orders' AND COLUMN_NAME='status'");
      const [oldIndex,newIndex,referenceColumn,referenceUnique]=await Promise.all([
        hasIndex(connection,'payment_orders','campaign_entry_id'),
        hasIndex(connection,'payment_orders','idx_order_entry'),
        hasColumn(connection,'payment_orders','payment_reference'),
        hasIndex(connection,'payment_orders','uq_payment_reference')
      ]);
      const expiredStatus=String(status?.COLUMN_TYPE||'').includes("'expired'");
      if(!oldIndex&&newIndex&&referenceColumn&&referenceUnique&&expiredStatus)return true;
      if(oldIndex&&!newIndex&&!referenceColumn&&!referenceUnique&&!expiredStatus)return false;
      throw new Error('Partial or incompatible DDL detected in 20261114_001_payment_expiry_reference.sql statement 1. Inspect payment_orders before repair.');
    }
    if(index===1)return false; // Deterministic payment-reference backfill is safe to replay.
    if(index===2){
      const [[column]]=await connection.execute("SELECT IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='payment_orders' AND COLUMN_NAME='payment_reference'");
      return column?.IS_NULLABLE==='NO';
    }
    if(index===3)return hasIndex(connection,'payment_orders','idx_payment_expiry');
    if(index===4)return allSchemaChecks(connection,[
      hasColumn(connection,'telegram_notification_outbox','last_error'),
      hasColumn(connection,'telegram_notification_outbox','locked_at'),
      hasColumn(connection,'telegram_notification_outbox','updated_at')
    ],'Partial DDL detected in 20261114_001_payment_expiry_reference.sql statement 5. Inspect telegram_notification_outbox before repair.');
  }
  if(file==='20261114_002_campaign_details.sql'){
    if(index===0)return allSchemaChecks(connection,[
      hasColumn(connection,'campaigns','poster_file_id'),
      hasColumn(connection,'campaigns','prize_title'),
      hasColumn(connection,'campaigns','prize_description'),
      hasColumn(connection,'campaigns','prize_value'),
      hasColumn(connection,'campaigns','draw_at'),
      hasColumn(connection,'campaigns','terms'),
      hasColumn(connection,'campaigns','payment_methods')
    ],'Partial DDL detected in 20261114_002_campaign_details.sql statement 1. Inspect campaigns before repair.');
    if(index===1){
      const [[step]]=await connection.execute("SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_wizards' AND COLUMN_NAME='step'");
      const type=String(step?.COLUMN_TYPE||'');
      const expanded=['poster','prize_title','prize_description','prize_value','starts_at','ends_at','draw_at','terms','payment_methods'];
      const present=expanded.filter(value=>type.includes("'"+value+"'"));
      if(present.length===expanded.length)return true;
      if(present.length)throw new Error('Partial DDL detected in 20261114_002_campaign_details.sql admin_wizards enum. Inspect admin_wizards.step before repair.');
      return false;
    }
  }
  if(file==='20261114_008_outbox_uncertain_delivery.sql'&&index===0){
    // schema.sql already includes the 'uncertain' enum value; this migration adds only the lease column and index.
    return allSchemaChecks(connection,[
      hasColumn(connection,'telegram_notification_outbox','lease_token'),
      hasIndex(connection,'telegram_notification_outbox','idx_outbox_lease')
    ],'Partial DDL detected in 20261114_008_outbox_uncertain_delivery.sql. Inspect telegram_notification_outbox before repair.');
  }
  if(file==='20261115_009_correlation_and_delivery_history.sql'){
    if(index===0)return allSchemaChecks(connection,[
      hasColumn(connection,'processed_updates','correlation_id'),
      hasIndex(connection,'processed_updates','idx_processed_correlation')
    ],'Partial DDL detected in 20261115_009_correlation_and_delivery_history.sql statement 1. Inspect processed_updates before repair.');
    if(index===1)return allSchemaChecks(connection,[
      hasColumn(connection,'telegram_notification_outbox','correlation_id'),
      hasColumn(connection,'telegram_notification_outbox','manual_retry_count'),
      hasIndex(connection,'telegram_notification_outbox','idx_outbox_correlation')
    ],'Partial DDL detected in 20261115_009_correlation_and_delivery_history.sql statement 2. Inspect telegram_notification_outbox before repair.');
    if(index===2){
      const [[column]]=await connection.execute("SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='telegram_rate_limits' AND COLUMN_NAME='request_count'");
      const type=String(column?.COLUMN_TYPE||'').toLowerCase();
      if(type==='int unsigned')return true;
      if(type==='smallint unsigned')return false;
      throw new Error('Unexpected telegram_rate_limits.request_count type during migration recovery.');
    }
    if(index===3)return allSchemaChecks(connection,[
      hasColumn(connection,'payment_events','correlation_id'),
      hasIndex(connection,'payment_events','idx_payment_event_correlation')
    ],'Partial DDL detected in 20261115_009_correlation_and_delivery_history.sql statement 4. Inspect payment_events before repair.');
    if(index===4)return allSchemaChecks(connection,[
      hasColumn(connection,'admin_audit_log','correlation_id'),
      hasIndex(connection,'admin_audit_log','idx_audit_correlation')
    ],'Partial DDL detected in 20261115_009_correlation_and_delivery_history.sql statement 5. Inspect admin_audit_log before repair.');
  }
  if(file==='20261117_001_campaign_code_sequence.sql'){
    if(index===0){
      const [[legacyOverflow]]=await connection.execute(
        'SELECT campaign_id,COUNT(*) AS total FROM campaign_codes GROUP BY campaign_id HAVING COUNT(*)>999999 LIMIT 1'
      );
      if(legacyOverflow) throw new Error('Legacy campaign has more than 999999 issued codes; stop migration and reconcile sequence capacity before applying campaign code migration.');
      return hasIndex(connection,'campaign_entries','uq_entry_id_campaign');
    }
    if(index===1){
      const [[mismatchedCode]]=await connection.execute(
        'SELECT cc.id,cc.campaign_id AS code_campaign_id,ce.campaign_id AS entry_campaign_id FROM campaign_codes cc JOIN campaign_entries ce ON ce.id=cc.campaign_entry_id WHERE cc.campaign_id<>ce.campaign_id LIMIT 1'
      );
      if(mismatchedCode) throw new Error('Legacy campaign code '+mismatchedCode.id+' references campaign '+mismatchedCode.code_campaign_id+' but its entry belongs to campaign '+mismatchedCode.entry_campaign_id+'. Reconcile this data before applying the composite campaign-code foreign key.');
      const checks=await Promise.all([
        hasColumn(connection,'campaign_codes','sequence_number'),
        hasColumn(connection,'campaign_codes','random_prefix'),
        hasColumn(connection,'campaign_codes','random_suffix'),
        hasColumn(connection,'campaign_codes','format_version'),
        hasColumn(connection,'campaign_codes','status'),
        hasIndex(connection,'campaign_codes','uq_campaign_sequence'),
        hasIndex(connection,'campaign_codes','idx_campaign_code_status'),
        hasForeignKey(connection,'campaign_codes','fk_code_entry_campaign')
      ]);
      if(checks.every(Boolean)) return true;
      if(checks.some(Boolean)) throw new Error('Partial DDL detected in 20261117_001_campaign_code_sequence.sql (campaign_codes). Stop migration and inspect campaign_codes schema before repair.');
      return false;
    }
    if(index===2) return hasTable(connection,'campaign_code_counters');
    // Legacy sequence backfill and counter seeding are idempotent and safe to replay.
    return false;
  }
  if(file==='20261117_003_verifiable_campaign_draws.sql'){
    if(index===0) return allSchemaChecks(connection,[
      hasColumn(connection,'campaign_draws','winner_count'),
      hasColumn(connection,'campaign_draws','seed_ciphertext'),
      hasColumn(connection,'campaign_draws','seed_nonce'),
      hasColumn(connection,'campaign_draws','seed_tag'),
      hasColumn(connection,'campaign_draws','revealed_seed'),
      hasColumn(connection,'campaign_draws','candidate_snapshot_hash'),
      hasIndex(connection,'campaign_draws','uq_draw_id_campaign')
    ],'Partial DDL detected in verifiable campaign draw migration (campaign_draws). Inspect schema before repair.');
    if(index===1) return allSchemaChecks(connection,[
      hasIndex(connection,'campaign_codes','uq_campaign_code_id_campaign')
    ],'Partial DDL detected in verifiable campaign draw migration (campaign_codes). Inspect schema before repair.');
    if(index===2) return allSchemaChecks(connection,[
      hasColumn(connection,'draw_candidates','campaign_id'),
      hasColumn(connection,'draw_candidates','participant_id'),
      hasColumn(connection,'draw_candidates','code_snapshot'),
      hasIndex(connection,'draw_candidates','uq_draw_candidate_campaign'),
      hasIndex(connection,'draw_candidates','uq_candidate_id_draw_campaign'),
      hasForeignKey(connection,'draw_candidates','fk_candidate_draw_campaign'),
      hasForeignKey(connection,'draw_candidates','fk_candidate_code_campaign'),
      hasForeignKey(connection,'draw_candidates','fk_candidate_participant')
    ],'Partial DDL detected in verifiable campaign draw migration (draw_candidates). Inspect schema before repair.');
    if(index===3) return allSchemaChecks(connection,[
      hasColumn(connection,'draw_winners','campaign_id'),
      hasColumn(connection,'draw_winners','participant_id'),
      hasColumn(connection,'draw_winners','candidate_id'),
      hasColumn(connection,'draw_winners','code_snapshot'),
      hasIndex(connection,'draw_winners','uq_draw_winner_participant'),
      hasForeignKey(connection,'draw_winners','fk_winner_draw_campaign'),
      hasForeignKey(connection,'draw_winners','fk_winner_candidate'),
      hasForeignKey(connection,'draw_winners','fk_winner_candidate_draw'),
      hasForeignKey(connection,'draw_winners','fk_winner_code_campaign'),
      hasForeignKey(connection,'draw_winners','fk_winner_participant')
    ],'Partial DDL detected in verifiable campaign draw migration (draw_winners). Inspect schema before repair.');
  }
  if(file==='20261117_004_draw_commitment_publication.sql'){
    if(index===0) return allSchemaChecks(connection,[
      hasColumn(connection,'campaign_draws','commitment_publication_reference'),
      hasColumn(connection,'campaign_draws','commitment_published_at'),
      hasColumn(connection,'campaign_draws','commitment_published_by')
    ],'Partial DDL detected in draw commitment publication migration. Inspect campaign_draws before repair.');
    if(index===1){
      const [[step]]=await connection.execute(
        "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_wizards' AND COLUMN_NAME='step'"
      );
      const requiredSteps=[
        'select_type','title','description','poster','prize_title','prize_description',
        'prize_value','starts_at','ends_at','draw_at','terms','capacity','codes',
        'price','payment_methods','confirm','payment_settings','payment_reject',
        'draw_publication_reference','draw_publication_confirm'
      ];
      const enumType=String(step?.COLUMN_TYPE||'');
      const hasPublicationStep=enumType.includes("'draw_publication_reference'")||enumType.includes("'draw_publication_confirm'");
      const ready=requiredSteps.every(value=>enumType.includes("'"+value+"'"));
      if(ready) return true;
      if(hasPublicationStep) throw new Error('Partial or incompatible DDL detected in admin_wizards publication workflow enum: one or more legacy wizard steps are missing. Inspect schema before repair.');
      return false;
    }
  }
  if(file==='20261117_006_draw_relational_integrity.sql'){
    if(index===0){
      const [[legacy]]=await connection.execute('SELECT (SELECT COUNT(*) FROM draw_candidates)+(SELECT COUNT(*) FROM draw_winners) AS total');
      if(Number(legacy.total)>0) throw new Error('Draw relational-integrity migration requires empty legacy draw tables. Existing draw evidence must be reviewed and reconciled explicitly; no historical candidate snapshot will be inferred.');
      return hasIndex(connection,'campaign_entries','uq_entry_campaign_participant');
    }
    if(index===1) return hasIndex(connection,'campaign_codes','uq_code_entry_campaign_value');
    if(index===2){
      const [[legacy]]=await connection.execute('SELECT (SELECT COUNT(*) FROM draw_candidates)+(SELECT COUNT(*) FROM draw_winners) AS total');
      if(Number(legacy.total)>0) throw new Error('Draw relational-integrity migration requires empty legacy draw tables. Existing draw evidence must be reviewed and reconciled explicitly; no historical candidate snapshot will be inferred.');
      return hasColumn(connection,'draw_candidates','campaign_entry_id');
    }
    if(index===3){
      const [[rows]]=await connection.execute('SELECT COUNT(*) AS total FROM draw_candidates');
      if(Number(rows.total)>0) throw new Error('Draw candidates appeared during migration preflight. Stop and inspect before continuing.');
      return false; // Deterministic no-op backfill; safe to replay after interruption.
    }
    if(index===4) return allSchemaChecks(connection,[
      hasIndex(connection,'draw_candidates','uq_candidate_full_identity'),
      hasCheckConstraint(connection,'draw_candidates','chk_draw_candidate_identity_complete'),
      hasForeignKey(connection,'draw_candidates','fk_candidate_entry_participant'),
      hasForeignKey(connection,'draw_candidates','fk_candidate_code_entry_value')
    ],'Partial DDL detected in draw candidate relational-integrity constraints. Inspect draw_candidates before repair.');
    if(index===5) return hasColumn(connection,'draw_winners','campaign_entry_id');
    if(index===6){
      const [[rows]]=await connection.execute('SELECT COUNT(*) AS total FROM draw_winners');
      if(Number(rows.total)>0) throw new Error('Draw winners appeared during migration preflight. Stop and inspect before continuing.');
      return false; // Deterministic no-op backfill; safe to replay after interruption.
    }
    if(index===7) return allSchemaChecks(connection,[
      hasCheckConstraint(connection,'draw_winners','chk_draw_winner_identity_complete'),
      hasForeignKey(connection,'draw_winners','fk_winner_exact_candidate')
    ],'Partial DDL detected in draw winner relational-integrity constraints. Inspect draw_winners before repair.');
  }
  if(file==='20261117_005_draw_seed_keyring.sql' && index===0){
    const [[column]]=await connection.execute(
      "SELECT COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaign_draws' AND COLUMN_NAME='seed_key_id'"
    );
    if(!column) return false;
    if(String(column.COLUMN_TYPE).toLowerCase()!=='varchar(64)'||column.IS_NULLABLE!=='NO'||String(column.COLUMN_DEFAULT)!=='legacy-env') throw new Error('Unexpected existing campaign_draws.seed_key_id definition; inspect schema before replaying keyring migration.');
    return true;
  }
  if(file==='20261117_002_admin_campaign_code_search.sql' && index===0){
    const checks=await Promise.all([
      hasColumn(connection,'admin_search_sessions','campaign_id'),
      hasIndex(connection,'admin_search_sessions','idx_admin_search_campaign'),
      hasForeignKey(connection,'admin_search_sessions','fk_admin_search_campaign')
    ]);
    const [[step]]=await connection.execute(
      "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_search_sessions' AND COLUMN_NAME='step'"
    );
    const enumReady=Boolean(step?.COLUMN_TYPE?.includes("'campaign_code'"));
    if(checks.every(Boolean) && enumReady) return true;
    if(checks.some(Boolean) || enumReady) throw new Error('Partial DDL detected in 20261117_002_admin_campaign_code_search.sql. Stop migration and inspect admin_search_sessions schema before repair.');
    return false;
  }
  if(file==='20261119_001_campaign_edit_wizard_step.sql' && index===0){
    const [[step]]=await connection.execute(
      "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_wizards' AND COLUMN_NAME='step'"
    );
    const enumType=String(step?.COLUMN_TYPE||'');
    const requiredSteps=[
      'select_type','title','description','poster','prize_title','prize_description',
      'prize_value','starts_at','ends_at','draw_at','terms','capacity','codes',
      'price','payment_methods','confirm','payment_settings','payment_reject',
      'draw_publication_reference','draw_publication_confirm'
    ];
    const ready=requiredSteps.every(value=>enumType.includes("'"+value+"'"));
    if(!ready) throw new Error('Incompatible admin_wizards.step enum detected before campaign edit wizard migration. Inspect the enum before repair.');
    if(enumType.includes("'campaign_edit_value'")) return true;
    return false;
  }
  if(file==='20261118_001_participant_search_state.sql' && index===0){
    const hasQueryText=await hasColumn(connection,'admin_search_sessions','query_text');
    const [[step]]=await connection.execute(
      "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_search_sessions' AND COLUMN_NAME='step'"
    );
    const hasResultsStep=Boolean(step?.COLUMN_TYPE?.includes("'participant_results'"));
    if(hasQueryText&&hasResultsStep)return true;
    if(hasQueryText||hasResultsStep)throw new Error('Partial DDL detected in 20261118_001_participant_search_state.sql. Inspect admin_search_sessions before repair.');
    return false;
  }
  if(file==='20261118_002_paid_code_quantity.sql'){
    if(index===1) await assertPaidCodeQuantityBackfillSafe(connection);
    if(index===0){
      const [[column]]=await connection.execute(
        "SELECT COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='payment_orders' AND COLUMN_NAME='requested_code_count'"
      );
      if(!column) return false;
      if(String(column.COLUMN_TYPE).toLowerCase()==='smallint unsigned'&&column.IS_NULLABLE==='NO'&&String(column.COLUMN_DEFAULT)==='1') return true;
      throw new Error('Unexpected payment_orders.requested_code_count schema; inspect the table before migration recovery.');
    }
    return false; // The legacy-order backfill is deterministic and safe to replay.
  }
  return false;
}

export async function migrate({stopBefore}={}){
  assertMigrationAllowed({database:config.MYSQL_DATABASE,nodeEnv:config.NODE_ENV,host:config.MYSQL_HOST});
  const base=await readFile(path.join(here,'schema.sql'),'utf8');
  const c=await getMigrationPool().getConnection();
  let lockAcquisitionResolved=false,lockAcquired=false;
  try{
    const [[lock]]=await c.query('SELECT GET_LOCK(?, 30) AS acquired',[LOCK_NAME]);
    const lockResult=lock?.acquired;
    if(lockResult===null||lockResult===undefined||![0,1].includes(Number(lockResult)))throw new Error('Database migration lock acquisition returned an indeterminate result; connection will be discarded.');
    lockAcquisitionResolved=true;
    lockAcquired=Number(lockResult)===1;
    if(!lockAcquired)throw new Error('Could not acquire the database migration lock within 30 seconds.');

    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(120) PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    const dir=path.join(here,'migrations');
    const files=(await readdir(dir)).filter(x=>x.endsWith('.sql')).sort();
    if(stopBefore!==undefined){
      if(config.NODE_ENV!=='test')throw new Error('Migration stopBefore is available only in test environments.');
      if(typeof stopBefore!=='string'||!files.includes(stopBefore))throw new Error('Unknown migration stopBefore target.');
    }
    const [appliedRows]=await c.execute('SELECT version FROM schema_migrations ORDER BY version');
    assertMigrationHistoryIntegrity(appliedRows.map(row=>row.version),files);

    // Fail closed before base schema or migration DDL if production history
    // references migration files that are absent from this release source.
    for(const statement of splitSql(base))await c.query(statement);
    for(const file of files){
      if(file===stopBefore)break;
      const sql=await readFile(path.join(dir,file),'utf8');
      const checksum=createHash('sha256').update(sql).digest('hex');
      const [[existing]]=await c.execute('SELECT checksum FROM schema_migrations WHERE version=?',[file]);
      if(existing){
        if(existing.checksum!==checksum)throw new Error('Applied migration was modified: '+file);
        continue;
      }
      const statements=splitSql(sql);
      for(let index=0;index<statements.length;index++){
        if(await migrationStatementAlreadyApplied(c,file,index)) continue;
        await c.query(statements[index]);
      }
      await c.execute('INSERT INTO schema_migrations(version,checksum) VALUES(?,?)',[file,checksum]);
    }
  }finally{
    await releaseMigrationConnection(c,{lockAcquisitionResolved,lockAcquired,lockName:LOCK_NAME});
  }
}
