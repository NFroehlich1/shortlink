package com.example.shortener.database;

import java.util.List;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
class DatabaseAccessRepository {
	private final JdbcClient jdbc;

	DatabaseAccessRepository(JdbcClient jdbc) {
		this.jdbc = jdbc;
	}

	record Login(String name, boolean hasAdminRights, boolean canCreateObjects, boolean hasMemberships) {}

	Login currentLogin() {
		return jdbc.sql("""
				SELECT rolname AS name,
				       rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls AS has_admin_rights,
				       has_database_privilege(current_database(), 'CREATE')
				           OR has_schema_privilege('public', 'CREATE') AS can_create_objects,
				       EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid) AS has_memberships
				FROM pg_roles WHERE rolname = current_user
				""").query(Login.class).single();
	}

	record TableAccess(String owner, boolean visibleByName, boolean canManageTable, boolean canGrantAccess) {}

	TableAccess tableAccess(String table) {
		return jdbc.sql("""
				SELECT pg_get_userbyid(relowner) AS owner,
				       pg_table_is_visible(oid) AS visible_by_name,
				       has_table_privilege(oid, 'DELETE, TRUNCATE, TRIGGER, MAINTAIN')
				           OR has_any_column_privilege(oid, 'REFERENCES') AS can_manage_table,
				       has_any_column_privilege(oid,
				           'SELECT WITH GRANT OPTION, INSERT WITH GRANT OPTION, UPDATE WITH GRANT OPTION')
				           AS can_grant_access
				FROM pg_class WHERE oid = CAST(:table AS regclass)
				""").param("table", table).query(TableAccess.class).single();
	}

	record ColumnAccess(String name, boolean canRead, boolean canInsert, boolean canUpdate) {}

	// PostgreSQL includes permissions granted to the whole table and to PUBLIC.
	List<ColumnAccess> columnAccess(String table) {
		return jdbc.sql("""
				SELECT attname AS name,
				       has_column_privilege(attrelid, attnum, 'SELECT') AS can_read,
				       has_column_privilege(attrelid, attnum, 'INSERT') AS can_insert,
				       has_column_privilege(attrelid, attnum, 'UPDATE') AS can_update
				FROM pg_attribute
				WHERE attrelid = CAST(:table AS regclass) AND attnum > 0 AND NOT attisdropped
				""").param("table", table).query(ColumnAccess.class).list();
	}
}
