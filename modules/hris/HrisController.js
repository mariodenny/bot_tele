import { HrisService, getLocalDateAndDateTime } from './HrisService.js';

export const HrisController = {
  async index(req, res) {
    try {
      const selectedDate = req.query.date || getLocalDateAndDateTime().date;
      const selectedEmployeeId = req.query.employee_id || '';
      const selectedStatus = req.query.status || '';

      const [employees, attendances, recap] = await Promise.all([
        HrisService.listEmployees(),
        HrisService.getAttendances({
          date: selectedDate === 'all' ? null : selectedDate,
          employeeId: selectedEmployeeId || null,
          status: selectedStatus || null,
        }),
        HrisService.getDailyRecap(selectedDate === 'all' ? getLocalDateAndDateTime().date : selectedDate),
      ]);

      res.render('hris/index', {
        title: 'HRIS — Employee Attendance',
        activeMenu: 'hris',
        employees,
        attendances,
        summary: recap.summary,
        filters: {
          date: selectedDate,
          employee_id: selectedEmployeeId,
          status: selectedStatus,
        },
        today: getLocalDateAndDateTime().date,
        success: req.query.success || null,
        error: req.query.error || null,
      });
    } catch (error) {
      res.status(500).render('error', { title: 'Error', message: error.message });
    }
  },

  async createEmployee(req, res) {
    try {
      await HrisService.registerEmployee({
        employeeCode: req.body.employee_code,
        telegramUserId: req.body.telegram_user_id,
        telegramUsername: req.body.telegram_username,
        fullName: req.body.full_name,
        department: req.body.department,
        position: req.body.position,
      });
      res.redirect('/hris?success=Employee+saved+successfully');
    } catch (error) {
      res.redirect(`/hris?error=${encodeURIComponent(error.message)}`);
    }
  },

  async deleteEmployee(req, res) {
    try {
      await HrisService.deleteEmployee(req.params.id);
      res.redirect('/hris?success=Employee+removed');
    } catch (error) {
      res.redirect(`/hris?error=${encodeURIComponent(error.message)}`);
    }
  },

  async recordAttendance(req, res) {
    try {
      await HrisService.recordManualAttendance({
        employeeId: req.body.employee_id,
        attendanceDate: req.body.attendance_date,
        status: req.body.status,
        checkInTime: req.body.check_in_time,
        checkOutTime: req.body.check_out_time,
        notes: req.body.notes,
      });
      res.redirect('/hris?success=Attendance+recorded');
    } catch (error) {
      res.redirect(`/hris?error=${encodeURIComponent(error.message)}`);
    }
  },

  async exportCsv(req, res) {
    try {
      const date = req.query.date && req.query.date !== 'all' ? req.query.date : null;
      const records = await HrisService.getAttendances({ date, limit: 500 });
      const csv = HrisService.buildCsv(records);
      const filename = `attendance_${date || 'all'}.csv`;

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(csv);
    } catch (error) {
      res.redirect(`/hris?error=${encodeURIComponent(error.message)}`);
    }
  },
};
