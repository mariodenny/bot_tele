import { query } from '../../db.js';

export const HrisRepository = {
  // --- Employees ---
  async findAllEmployees() {
    return query(
      `SELECT id, employee_code, telegram_user_id, telegram_username, full_name, department, position, status, created_at
       FROM employees
       ORDER BY id DESC`
    );
  },

  async findEmployeeById(id) {
    const rows = await query(`SELECT * FROM employees WHERE id = ? LIMIT 1`, [id]);
    return rows[0] || null;
  },

  async findEmployeeByTelegramId(telegramUserId) {
    const rows = await query(
      `SELECT * FROM employees WHERE telegram_user_id = ? LIMIT 1`,
      [telegramUserId]
    );
    return rows[0] || null;
  },

  async countEmployees() {
    const rows = await query(`SELECT COUNT(*) AS total FROM employees WHERE status = 'active'`);
    return rows[0]?.total || 0;
  },

  async createEmployee({
    employeeCode,
    telegramUserId = null,
    telegramUsername = null,
    fullName,
    department = 'General',
    position = 'Staff',
    status = 'active',
  }) {
    const result = await query(
      `INSERT INTO employees (employee_code, telegram_user_id, telegram_username, full_name, department, position, status)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [employeeCode, telegramUserId, telegramUsername, fullName, department, position, status]
    );
    return this.findEmployeeById(result.insertId);
  },

  async updateEmployee(id, { fullName, department, position, status, telegramUserId, telegramUsername }) {
    await query(
      `UPDATE employees
       SET full_name = ?, department = ?, position = ?, status = ?, telegram_user_id = ?, telegram_username = ?
       WHERE id = ?`,
      [fullName, department, position, status, telegramUserId, telegramUsername, id]
    );
    return this.findEmployeeById(id);
  },

  async deleteEmployee(id) {
    await query(`DELETE FROM employees WHERE id = ?`, [id]);
  },

  // --- Attendances ---
  async findAttendanceByEmployeeAndDate(employeeId, attendanceDate) {
    const rows = await query(
      `SELECT * FROM attendances
       WHERE employee_id = ? AND attendance_date = ?
       LIMIT 1`,
      [employeeId, attendanceDate]
    );
    return rows[0] || null;
  },

  async createCheckIn({ employeeId, attendanceDate, checkInTime, status, notes = null, source = 'telegram' }) {
    const result = await query(
      `INSERT INTO attendances (employee_id, attendance_date, check_in_time, status, notes, source)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [employeeId, attendanceDate, checkInTime, status, notes, source]
    );
    return result.insertId;
  },

  async updateBreakStart(attendanceId, breakStartTime) {
    await query(
      `UPDATE attendances SET break_start_time = ? WHERE id = ?`,
      [breakStartTime, attendanceId]
    );
  },

  async updateBreakEnd(attendanceId, { breakEndTime, breakMinutes }) {
    await query(
      `UPDATE attendances SET break_end_time = ?, break_minutes = ? WHERE id = ?`,
      [breakEndTime, breakMinutes, attendanceId]
    );
  },

  async updateCheckOut(attendanceId, { checkOutTime, workHours, notes = null }) {
    await query(
      `UPDATE attendances
       SET check_out_time = ?,
           work_hours = ?,
           notes = CASE
             WHEN ? IS NOT NULL AND ? != '' THEN
               CASE WHEN notes IS NOT NULL AND notes != '' THEN CONCAT(notes, ' | Out: ', ?) ELSE ? END
             ELSE notes
           END
       WHERE id = ?`,
      [checkOutTime, workHours, notes, notes, notes, notes, attendanceId]
    );
  },

  async upsertLeaveOrStatus({ employeeId, attendanceDate, status, notes = null, source = 'telegram' }) {
    await query(
      `INSERT INTO attendances (employee_id, attendance_date, status, notes, source)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         status = VALUES(status),
         notes = VALUES(notes),
         source = VALUES(source)`,
      [employeeId, attendanceDate, status, notes, source]
    );
  },

  async findEmployeeRecentAttendances(employeeId, limit = 10) {
    const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 60);
    return query(
      `SELECT id, attendance_date, check_in_time, break_start_time, break_end_time, break_minutes,
              check_out_time, work_hours, status, notes, source
       FROM attendances
       WHERE employee_id = ?
       ORDER BY attendance_date DESC
       LIMIT ${safeLimit}`,
      [employeeId]
    );
  },

  async findAttendances({ date = null, employeeId = null, status = null, limit = 100 } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const conditions = [];
    const params = [];

    if (date) {
      conditions.push('a.attendance_date = ?');
      params.push(date);
    }
    if (employeeId) {
      conditions.push('a.employee_id = ?');
      params.push(Number(employeeId));
    }
    if (status) {
      conditions.push('a.status = ?');
      params.push(status);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    return query(
      `SELECT a.id, a.employee_id, a.attendance_date, a.check_in_time,
              a.break_start_time, a.break_end_time, a.break_minutes,
              a.check_out_time, a.work_hours, a.status, a.notes, a.source,
              e.employee_code, e.full_name, e.department, e.position, e.telegram_username
       FROM attendances a
       INNER JOIN employees e ON e.id = a.employee_id
       ${whereClause}
       ORDER BY a.attendance_date DESC, a.check_in_time DESC
       LIMIT ${safeLimit}`,
      params
    );
  },

  async getDailySummary(date) {
    const rows = await query(
      `SELECT
         COUNT(*) AS total_records,
         SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) AS present_count,
         SUM(CASE WHEN status = 'late' THEN 1 ELSE 0 END) AS late_count,
         SUM(CASE WHEN status IN ('sick', 'permit', 'annual_leave') THEN 1 ELSE 0 END) AS leave_count,
         SUM(CASE WHEN check_out_time IS NOT NULL THEN 1 ELSE 0 END) AS checked_out_count
       FROM attendances
       WHERE attendance_date = ?`,
      [date]
    );
    return (
      rows[0] || {
        total_records: 0,
        present_count: 0,
        late_count: 0,
        leave_count: 0,
        checked_out_count: 0,
      }
    );
  },
};
