import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { CERTIFICATE_FONTS } from '../certificates/certificate-pdf.service';
import { ReportsService } from './reports.service';
import { REPORT_LABELS, reportStatus } from './report-language';
export { REPORT_LABELS } from './report-language';
@Injectable()
export class ReportPdfService {
  async render(report: Awaited<ReturnType<ReportsService['get']>>): Promise<Buffer> {
    const doc=new PDFDocument({size:'A4',margin:42,info:{Title:report.title,Author:'V-Intern',CreationDate:new Date(report.createdAt)}});
    const chunks:Buffer[]=[];
    const result=new Promise<Buffer>((resolve,reject)=>{doc.on('data',(b:Buffer)=>chunks.push(b));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject);});
    const text=(value:string,bold=false,size=10)=>doc.font(bold?CERTIFICATE_FONTS.bold:CERTIFICATE_FONTS.regular).fontSize(size).fillColor('#142346').text(value);
    const header=()=>{text('V-INTERN · BÁO CÁO',true,18);doc.moveDown(0.7);};
    header();text(report.title,true,15);doc.moveDown();
    text(`${REPORT_LABELS[report.kind]} · ${report.snapshot.projectName}`);
    text(`Thời điểm tổng hợp: ${new Date(report.createdAt).toISOString()}`);
    text(`Kỳ báo cáo: ${report.snapshot.scope.from??'Không giới hạn'} → ${report.snapshot.scope.to??'Không giới hạn'}`);
    text(`Mã báo cáo: ${report.id}`,false,8);doc.moveDown();
    for(const member of report.snapshot.members){
      if(doc.y>670){doc.addPage();header();}
      text(member.displayName??member.userId,true,11);
      text(`Công việc: ${member.completedTaskCount}/${member.totalTaskCount} · Hoàn thành: ${member.taskCompletionRate===null?'Chưa đo':member.taskCompletionRate+'%'} · Quá hạn: ${member.overdueOpenTaskCount}`);
      text(`Điểm đã chốt: ${member.averageEvaluationScore??'Chưa chấm'} · Bài nộp: ${member.submissionCount} · Duyệt: ${member.approvedCount} · Làm lại: ${member.reworkCount}`);
      doc.moveDown(0.7);
    }
    if(report.snapshot.details){
      const details=report.snapshot.details;
      doc.addPage();header();text('TIẾN ĐỘ VÀ PHÂN CÔNG',true,14);doc.moveDown();
      text(`Công việc ${details.summary.completed}/${details.summary.total} · Trễ ${details.summary.overdue} · Chờ việc liên quan ${details.summary.blocked} · Chưa phân công ${details.summary.unassigned}`);
      text(`Cảnh báo: ${reportStatus(details.summary.risk)}. ${details.summary.reasons.join(' ')}`);doc.moveDown();
      text('Tiến độ được tổng hợp tại thời điểm lập báo cáo.',false,8);doc.moveDown();
      for(const sprint of details.sprints){if(doc.y>680){doc.addPage();header();}text(`${sprint.name}: ${sprint.completed}/${sprint.total} · Trễ ${sprint.overdue} · Chờ ${sprint.blocked}`,true);}
      doc.moveDown();
      for(const task of details.tasks){
        if(doc.y>640){doc.addPage();header();}
        text(`${task.code} · ${task.title}`,true);
        text(`${task.assigneeName??'Chưa phân công'} · ${task.sprintName??'Chưa có đợt công việc'} · ${reportStatus(task.status)}${task.blocked?' · Chờ việc liên quan':''}`);
        text(`Hạn: ${task.dueDate?new Date(task.dueDate).toISOString():'Chưa đặt'} · Bài nộp: ${reportStatus(task.submissionStatus,'Chưa nộp')}`);
        text(`Chấm sơ bộ: ${reportStatus(task.aiStatus,'Chưa chấm')} · Điểm sơ bộ: ${task.aiScore??'—'} · Điểm giảng viên: ${task.instructorScore??'Chưa chấm'}`);doc.moveDown(0.6);
      }
      if(details.timeline.length){doc.addPage();header();text('LỊCH SỬ TRẠNG THÁI (tối đa 100)',true,13);doc.moveDown();for(const event of details.timeline){if(doc.y>690){doc.addPage();header();}text(`${new Date(event.createdAt).toISOString()} · ${event.taskCode} · ${reportStatus(event.toStatus)}`,false,9);}}
    }
    text('Số liệu được lưu tại thời điểm tạo báo cáo. Điểm đã chốt là kết quả chính thức.',false,8);
    doc.end();return result;
  }
}
