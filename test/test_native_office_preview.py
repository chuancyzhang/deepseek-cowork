"""Native preview bytes, session leases, and the unchanged editing boundary."""
import hashlib
import json
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
import zipfile

import pytest
from docx import Document
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from core import native_office_preview as native
from core.desktop_workbench import DesktopFiles
from core.workbench import WorkbenchError


@pytest.fixture
def source(tmp_path, monkeypatch):
    monkeypatch.setattr(native, 'session_preview_root', lambda scope: tmp_path / scope)
    path = tmp_path / 'guide.docx'
    document = Document(); document.add_heading('真实文档', 1); document.add_paragraph('可选择和查找的正文'); document.save(path)
    return path


def test_snapshot_diagnostic_and_display_share_bytes_during_source_changes(source):
    original = source.read_bytes()
    first = native.prepare_native_preview(source, 'session-a')
    assert first['payload']['warnings'] == [], 'insideH table styles are not tracked revisions'
    held = native.prepare_native_preview(source, 'session-a')
    snapshot = Path(first['payload']['preview_path'])
    assert snapshot.read_bytes() == original
    assert snapshot.stem == first['fingerprint'] == hashlib.sha256(original).hexdigest()
    source.write_bytes(b'half-written zip')
    with pytest.raises(WorkbenchError, match='损坏'):
        native.prepare_native_preview(source, 'session-a')
    assert snapshot.read_bytes() == original
    # A prepared-but-not-yet-registered grant must survive the old view closing.
    native.release_native_preview(first['id'])
    assert snapshot.exists()
    native.release_native_preview(held['id'])
    assert not snapshot.exists() and not snapshot.with_suffix(snapshot.suffix + '.json').exists()


def test_cache_isolated_by_session_and_reused_without_reinspection(source, monkeypatch):
    first = native.prepare_native_preview(source, 'a')
    other = native.prepare_native_preview(source, 'b')
    inspect = Mock(side_effect=AssertionError('unchanged bytes should use cached diagnostics'))
    monkeypatch.setattr(native, 'inspect_package', inspect)
    reopened = native.prepare_native_preview(source, 'a')
    assert reopened['payload']['preview_path'] == first['payload']['preview_path']
    assert first['payload']['preview_path'] != other['payload']['preview_path']
    native.release_native_preview(first['id']); native.release_native_preview(reopened['id'])
    assert Path(other['payload']['preview_path']).exists()
    native.release_native_preview(other['id'])


def test_normal_open_never_detects_or_starts_office_and_xlsx_remains_editable(source, monkeypatch):
    from core import office_renderers, document_preview
    monkeypatch.setattr(office_renderers, 'renderer_catalog', Mock(side_effect=AssertionError('office detection')))
    monkeypatch.setattr(document_preview, 'render_office_pdf', Mock(side_effect=AssertionError('office conversion')))
    storage = SimpleNamespace(get_conversation_record=lambda cid: {'meta': {'workspace_dir': str(source.parent)}})
    files = DesktopFiles(storage, None)
    opened = files.dispatch('file.open', {'conversation_id':'a', 'path':str(source)})
    assert opened['payload']['preview_kind'] == 'office_native'
    assert 'renderer' not in opened['payload']
    native.release_native_preview(opened['payload']['native_lease'])
    legacy = source.with_suffix('.doc'); legacy.write_bytes(b'legacy')
    assert files.dispatch('file.open', {'conversation_id':'a','path':str(legacy)})['payload']['preview_kind'] == 'office'
    book = Workbook(); book.active.append(['名称', '金额']); book.active.append(['预算', 12])
    path = source.with_suffix('.xlsx'); book.save(path)
    simple = files.dispatch('file.open', {'conversation_id':'a','path':str(path)})
    assert simple['payload']['kind'] == 'sheet' and not simple['payload'].get('read_only')
    chart = BarChart(); chart.add_data(Reference(book.active,min_col=2,min_row=1,max_row=2), titles_from_data=True)
    book.active.add_chart(chart,'D2'); book.save(path)
    complex_book = files.dispatch('file.open', {'conversation_id':'a','path':str(path)})
    assert complex_book['payload']['preview_kind'] == 'office_native'
    assert complex_book['payload']['read_only'] and complex_book['payload']['snapshot']['sheets']
    assert any('图表' in warning for warning in complex_book['payload']['warnings'])
    native.release_native_preview(complex_book['payload']['native_lease'])


def test_invalid_encrypted_large_and_external_parts(source, monkeypatch):
    with pytest.raises(WorkbenchError) as encrypted:
        native.inspect_package(b'\xd0\xcf\x11\xe0encrypted', '.docx')
    assert encrypted.value.code == 'encrypted_office'
    buffer = BytesIO()
    with zipfile.ZipFile(buffer,'w') as archive:
        archive.writestr('word/document.xml','<document/>')
        archive.writestr('word/_rels/document.xml.rels','<Relationships><Relationship TargetMode="External" Type="image" Target="https://example.invalid/pixel"/></Relationships>')
    assert '外部链接' in ' '.join(native.inspect_package(buffer.getvalue(),'.docx'))
    monkeypatch.setattr(native,'MAX_EXPANDED_BYTES',10)
    with pytest.raises(WorkbenchError) as large:
        native.inspect_package(buffer.getvalue(),'.docx')
    assert large.value.code == 'preview_too_large'


def test_weknora_office_bytes_use_native_snapshot_without_office(source, monkeypatch):
    import threading
    from core.library_preview import weknora_preview
    from core import document_preview
    monkeypatch.setattr(document_preview,'render_office_pdf',Mock(side_effect=AssertionError('office conversion')))
    provider = SimpleNamespace(request=Mock(return_value={'data':{'file_name':'指南.docx','file_type':'docx'}}),preview_html=Mock(return_value=source.read_bytes()))
    scope={'connection_id':'connection-a','user_id':'user-a','tenant_id':'tenant-a'}
    value=weknora_preview(provider,scope,'document',source.parent,threading.Event(),Mock())
    assert value['kind']=='library_preview' and value['name']=='指南.docx'
    assert value['payload']['preview_kind']=='office_native'
    snapshot=Path(value['payload']['preview_path'])
    assert len(str(snapshot.with_suffix(snapshot.suffix + '.json'))) < 260
    assert snapshot.read_bytes()==source.read_bytes()
    native.release_native_preview(value['payload']['native_lease'])
    assert not snapshot.exists()

    # Cancellation can arrive after parsing, before the host grants the bytes.
    from core.desktop_jobs import JobCancelled
    cancelled = threading.Event()
    prepare = native.prepare_native_preview
    def cancel_after_prepare(*args, **kwargs):
        result = prepare(*args, **kwargs)
        cancelled.set()
        return result
    monkeypatch.setattr(native, 'prepare_native_preview', cancel_after_prepare)
    with pytest.raises(JobCancelled):
        weknora_preview(provider, scope, 'document', source.parent, cancelled, Mock())
    assert not snapshot.exists()


def test_weknora_sheet_job_stays_small_and_expands_only_after_identity_check(source, monkeypatch):
    import threading
    from core.library_preview import weknora_preview
    from core.desktop_connections import Connections
    scope = {'source':'weknora','connection_id':'a','user_id':'u','tenant_id':'t','generation':1}
    book = Workbook()
    for row in range(2000):
        book.active.append([f'项目 {row}', row])
    path = source.with_suffix('.xlsx'); book.save(path)
    provider = Mock()
    provider.snapshot.return_value = scope
    provider.request.return_value = {'data':{'file_name':'预算.xlsx','file_type':'xlsx'}}
    provider.preview_html.return_value = path.read_bytes()
    result = weknora_preview(provider, scope, 'sheet', source.parent, threading.Event(), Mock())
    assert 'snapshot' not in result['payload']
    assert len(json.dumps(result).encode()) < 4096
    adapter = Connections.__new__(Connections)
    adapter.library = SimpleNamespace(source='weknora', provider=lambda _:provider)
    adapter.s = SimpleNamespace(jobs=SimpleNamespace(get=lambda _:{'status':'completed','result':result}))
    opened = adapter.dispatch('library.read_result', {'source':'weknora','job_id':'job'})
    sheet = next(iter(opened['payload']['snapshot']['sheets'].values()))
    assert sheet['cellData']['1999']['1']['v'] == 1999
    assert 'snapshot' not in result['payload'], 'expanding a response must not mutate the durable result'
    provider.snapshot.return_value = {**scope, 'user_id':'other'}
    monkeypatch.setattr(native, 'read_native_sheet_snapshot', Mock(side_effect=AssertionError('unauthorized read')))
    with pytest.raises(ValueError, match='账号'):
        adapter.dispatch('library.read_result', {'source':'weknora','job_id':'job'})
    native.release_native_preview(result['payload']['native_lease'])


@pytest.mark.parametrize('codes', [('invalid_xlsx',), ('file_too_large',), ('xlsx_xml_invalid',), ('too_many_cells',), ('xlsx_macro','office_uncompressed_too_large')])
def test_xlsx_fatal_preflight_errors_are_not_retried_as_preview(source, monkeypatch, codes):
    from core import deliverable_editing
    path=source.with_suffix('.xlsx');path.write_bytes(b'fixture')
    failure=deliverable_editing.DeliverableEditError(codes[0], '保留原始精确原因', codes=codes)
    monkeypatch.setattr(deliverable_editing, 'create_edit_session', Mock(side_effect=failure))
    monkeypatch.setattr(native, 'prepare_native_preview', Mock(side_effect=AssertionError('must not retry fatal errors')))
    files=DesktopFiles(SimpleNamespace(get_conversation_record=lambda _:{'meta':{'workspace_dir':str(source.parent)}}),None)
    with pytest.raises(deliverable_editing.DeliverableEditError) as raised:
        files.dispatch('file.open', {'conversation_id':'a','path':str(path)})
    assert raised.value is failure


def test_read_only_xlsx_preserves_reason_and_only_warns_for_missing_formula_results(source, monkeypatch):
    from core import deliverable_editing
    book=Workbook();sheet=book.active;sheet['A1']='=1+1';book.security.lockStructure=True
    path=source.with_suffix('.xlsx');book.save(path)
    original=path.read_bytes()
    monkeypatch.setattr(deliverable_editing, '_xlsx_populated_cell_count', Mock(side_effect=AssertionError('known read-only files should not scan worksheets twice')))
    files=DesktopFiles(SimpleNamespace(get_conversation_record=lambda _:{'meta':{'workspace_dir':str(source.parent)}}),None)
    for cached in [False, True]:
        buffer=BytesIO()
        with zipfile.ZipFile(BytesIO(original)) as incoming, zipfile.ZipFile(buffer,'w') as outgoing:
            for item in incoming.infolist():
                data=incoming.read(item)
                if cached and item.filename=='xl/worksheets/sheet1.xml':
                    data=data.replace(b'<v></v>', b'<v>2</v>').replace(b'<v/>', b'<v>2</v>')
                outgoing.writestr(item,data)
        path.write_bytes(buffer.getvalue())
        result=files.dispatch('file.open', {'conversation_id':'a','path':str(path)})
        warnings=' '.join(result['payload']['warnings'])
        assert '结构保护' in warnings
        assert ('没有保存计算结果' in warnings) is not cached
        if cached:
            visible=next(iter(result['payload']['snapshot']['sheets'].values()))
            assert visible['cellData']['0']['0']['v']==2
        native.release_native_preview(result['payload']['native_lease'])
