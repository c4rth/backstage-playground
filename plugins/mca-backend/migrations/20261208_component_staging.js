exports.up = async function up(knex) {
  await knex.schema.createTable('mca_component_staging', table => {
    table.string('sync_token').notNullable();
    table.string('component').notNullable();
    table.string('type').notNullable();
    table.string('prd_version').notNullable();
    table.string('p1_version').notNullable();
    table.string('p2_version').notNullable();
    table.string('p3_version').notNullable();
    table.string('p4_version').notNullable();
    table.string('application_code').notNullable();
    table.string('package_name').notNullable();
    table.primary(['sync_token', 'component']);
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTable('mca_component_staging');
};
