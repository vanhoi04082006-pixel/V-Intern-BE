import { Injectable } from '@nestjs/common';
import { Workbook } from 'exceljs';
import { ReportsService } from './reports.service';
import { reportStatus } from './report-language';
@Injectable()
export class ReportExcelService {
  async render(report:Awaited<ReturnType<ReportsService['get']>>):Promise<Buffer>{
    const workbook=new Workbook();workbook.creator='V-Intern';workbook.created=new Date(report.createdAt);
    const info=workbook.addWorksheet('Thông tin');info.columns=[{width:28},{width:72}];
    info.addRows([['Báo cáo',report.title],['Dự án',report.snapshot.projectName],['Thời điểm',new Date(report.createdAt).toISOString()],['Từ ngày',report.snapshot.scope.from??'Không giới hạn'],['Đến (không gồm)',report.snapshot.scope.to??'Không giới hạn'],['Mã',report.id]]);
    const sheet=workbook.addWorksheet('Hiệu suất',{views:[{state:'frozen',ySplit:1}],pageSetup:{orientation:'landscape',fitToPage:true}});
    sheet.columns=[{header:'Thành viên',key:'name',width:30},{header:'Công việc',key:'totalTaskCount',width:12},{header:'Hoàn thành',key:'completedTaskCount',width:14},{header:'Tỷ lệ (%)',key:'taskCompletionRate',width:14},{header:'Điểm đã chốt',key:'averageEvaluationScore',width:16},{header:'Quá hạn',key:'overdueOpenTaskCount',width:12},{header:'Bài nộp',key:'submissionCount',width:12},{header:'Đã duyệt',key:'approvedCount',width:12},{header:'Làm lại',key:'reworkCount',width:12}];
    for(const m of report.snapshot.members)sheet.addRow({...m,name:m.displayName??m.userId});
    sheet.getRow(1).eachCell(cell=>{cell.font={name:'Arial',bold:true,color:{argb:'FFFFFFFF'}};cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF1468FF'}};});
    sheet.autoFilter={from:{row:1,column:1},to:{row:sheet.rowCount,column:9}};
    sheet.eachRow((row,index)=>{row.height=index===1?26:22;if(index>1)row.eachCell(cell=>{cell.font={name:'Arial',size:11};if(index%2===0)cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF2F7FF'}};});});
    // Assign plain string values only; never construct formula objects from names/titles.
    const details = report.snapshot.details;
    if (details) {
      info.addRows([['Mức cảnh báo',reportStatus(details.summary.risk)],['Căn cứ',details.summary.reasons.join(' ')]]);
      const tasks=workbook.addWorksheet('Công việc và bài nộp',{views:[{state:'frozen',ySplit:1}]});
      tasks.columns=[{header:'Mã',key:'code',width:24},{header:'Công việc',key:'title',width:50},{header:'Người phụ trách',key:'assigneeName',width:28},{header:'Đợt công việc',key:'sprintName',width:28},{header:'Trạng thái',key:'status',width:18},{header:'Chờ việc liên quan',key:'blocked',width:20},{header:'Hạn',key:'dueDate',width:26},{header:'Bài nộp',key:'submissionStatus',width:22},{header:'Chấm sơ bộ',key:'aiStatus',width:22},{header:'Điểm sơ bộ',key:'aiScore',width:14},{header:'Điểm giảng viên',key:'instructorScore',width:14}];
      for(const task of details.tasks) tasks.addRow({...task,assigneeName:task.assigneeName??'Chưa phân công',blocked:task.blocked?'Có':'Không',dueDate:task.dueDate?new Date(task.dueDate).toISOString():'',
        status:reportStatus(task.status),submissionStatus:reportStatus(task.submissionStatus,'Chưa nộp'),aiStatus:reportStatus(task.aiStatus,'Chưa chấm')});
      const sprintSheet=workbook.addWorksheet('Đợt công việc');
      sprintSheet.columns=[{header:'Đợt công việc',key:'name',width:40},{header:'Trạng thái',key:'status',width:18},{header:'Tổng công việc',key:'total',width:14},{header:'Hoàn thành',key:'completed',width:14},{header:'Trễ',key:'overdue',width:14},{header:'Chờ',key:'blocked',width:14}];
      details.sprints.forEach(sprint=>sprintSheet.addRow({...sprint,status:reportStatus(sprint.status)}));
      const timeline=workbook.addWorksheet('Lịch sử');
      timeline.columns=[{header:'Công việc',key:'taskCode',width:30},{header:'Trạng thái',key:'toStatus',width:20},{header:'Thời điểm',key:'createdAt',width:28}];
      details.timeline.forEach(event=>timeline.addRow({...event,toStatus:reportStatus(event.toStatus),createdAt:new Date(event.createdAt).toISOString()}));
      for(const page of [tasks,sprintSheet,timeline]) {page.getRow(1).font={bold:true};page.eachRow(row=>{row.alignment={vertical:'top',wrapText:true};});}
    }
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
}
