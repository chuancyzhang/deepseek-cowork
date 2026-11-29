#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
mx_moni.py - 妙想模拟组合管理 skill
"""

import os
import sys
import json
import argparse
import re
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import time
import requests
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from runtime_support import configured_api_url, diagnostic, require_env, resolve_output_dir

def api_request(endpoint, payload):
    """发送 API 请求到妙想服务器"""
    api_key = require_env("MX_APIKEY")
    started_at = time.monotonic()
    diagnostic("mx_moni.request", endpoint, "start")
    try:
        response = requests.post(
            configured_api_url() + endpoint,
            headers={
                "apikey": api_key,
                "Content-Type": "application/json; charset=UTF-8",
            },
            json=payload,
            timeout=30,
        )
        response.raise_for_status()
        result = response.json()
        diagnostic(
            "mx_moni.request",
            endpoint,
            "finish" if result_succeeded(result) else "error",
            started_at=started_at,
            http_status=response.status_code,
            error_code=result.get("code", "") if isinstance(result, dict) else "",
        )
        return result
    except Exception as exc:
        diagnostic(
            "mx_moni.request",
            endpoint,
            "error",
            started_at=started_at,
            http_status=getattr(getattr(exc, "response", None), "status_code", None),
            error_code=type(exc).__name__,
        )
        raise

def parse_query(query_text):
    """保留查询兼容入口；写动作由 main 要求显式 --action。"""
    query = query_text.lower()
    for intent, words in (
        ('newPost', ('总结', '发帖', '操作帖', '经验交流')),
        ('cancel', ('撤单', '撤销', 'cancel')),
        ('buy', ('买入', 'buy', '建仓')),
        ('sell', ('卖出', 'sell', '减仓', '清仓')),
        ('positions', ('持仓',)),
        ('balance', ('资金',)),
        ('orders', ('委托', '订单', '成交记录', '历史成交')),
    ):
        if any(word in query for word in words):
            return intent
    return None


def result_succeeded(result):
    if not isinstance(result, dict) or result.get('code') not in ('0', 0, '200', 200):
        return False
    data = result.get('data')
    if isinstance(data, dict):
        return data.get('rc', 0) in (0, '0') and data.get('failCount', 0) in (0, '0', None)
    return True


def parse_price(value):
    try:
        return Decimal(value)
    except InvalidOperation as exc:
        raise argparse.ArgumentTypeError('价格必须是数字。') from exc


def build_parser():
    parser = argparse.ArgumentParser(description='妙想模拟组合：查询可用自然语言，写操作使用明确参数')
    parser.add_argument('query', nargs='*', help='只读查询，如“我的持仓”')
    parser.add_argument('--action', choices=['positions', 'balance', 'orders', 'buy', 'sell', 'cancel', 'newPost'])
    parser.add_argument('--stock-code', help='六位股票代码；单笔撤单同样需要')
    parser.add_argument('--quantity', type=int, help='股数')
    price = parser.add_mutually_exclusive_group()
    price.add_argument('--price', type=parse_price, help='限价，单位元')
    price.add_argument('--market', action='store_true', help='使用市价')
    cancel = parser.add_mutually_exclusive_group()
    cancel.add_argument('--order-id', help='委托编号，原样传递')
    cancel.add_argument('--all', action='store_true', help='明确撤销全部未成交委托')
    content = parser.add_mutually_exclusive_group()
    content.add_argument('--text', help='发帖正文')
    content.add_argument('--text-file', help='UTF-8 发帖正文文件')
    parser.add_argument('--auto-post', action='store_true', help='当日有委托时发布指定正文，需 --text 或 --text-file')
    parser.add_argument('--output-dir', help='输出目录；默认使用当前 Cowork 工作区')
    return parser


def build_request(args):
    intent = 'newPost' if args.auto_post else args.action or parse_query(' '.join(args.query))
    if args.auto_post and args.action not in (None, 'newPost'):
        raise ValueError('--auto-post 只能用于发帖。')
    if intent in ('buy', 'sell', 'cancel', 'newPost') and not (args.action or args.auto_post):
        raise ValueError('写操作请使用 --action，并提供明确的操作参数；不从自然语言猜测价格、数量或撤单范围。')
    if intent in ('positions', 'balance'):
        payload = {'moneyUnit': 1}
    elif intent == 'orders':
        payload = {'fltOrderDrt': 0, 'fltOrderStatus': 0}
    elif intent in ('buy', 'sell'):
        if not re.fullmatch(r'[0-9]{6}', args.stock_code or ''):
            raise ValueError('买卖操作需要 --stock-code 六位股票代码。')
        if args.quantity is None or args.quantity <= 0:
            raise ValueError('买卖操作需要 --quantity 正整数股数。')
        payload = {'type': intent, 'stockCode': args.stock_code, 'quantity': args.quantity,
                   'useMarketPrice': args.market}
        if not args.market:
            if args.price is None or not args.price.is_finite() or args.price <= 0:
                raise ValueError('限价操作需要 --price 正数价格，市价操作请使用 --market。')
            places = 2 if args.stock_code[0] in ('6', '9') else 3
            payload['price'] = int((args.price * 10 ** places).quantize(Decimal('1'), rounding=ROUND_HALF_UP))
    elif intent == 'cancel':
        if args.all:
            payload = {'type': 'all'}
        else:
            if not args.order_id or not args.order_id.strip():
                raise ValueError('单笔撤单需要 --order-id；全撤必须明确使用 --all。')
            if not re.fullmatch(r'[0-9]{6}', args.stock_code or ''):
                raise ValueError('单笔撤单需要 --stock-code 六位股票代码。')
            payload = {'type': 'order', 'orderId': args.order_id, 'stockCode': args.stock_code}
    elif intent == 'newPost':
        text = Path(args.text_file).read_text(encoding='utf-8-sig') if args.text_file else args.text or ''
        if not text.strip():
            raise ValueError('发帖需要 --text 或 --text-file 提供非空正文。')
        payload = {'text': text}
    else:
        raise ValueError('请提供 --action，或使用“我的持仓”“我的资金”“我的委托”等只读查询。')
    return intent, '/api/claw/mockTrading/' + ('trade' if intent in ('buy', 'sell') else intent), payload


def auto_post_at_close(text):
    """只在北京时间当日存在委托时发布用户提供的正文。"""
    result = api_request('/api/claw/mockTrading/orders', {'fltOrderDrt': 0, 'fltOrderStatus': 0})
    if not result_succeeded(result):
        return result
    beijing = timezone(timedelta(hours=8))
    today = datetime.now(beijing).date()
    has_orders_today = False
    for order in result.get('data', {}).get('orders', []):
        stamp = float(order['time'])
        if stamp > 100_000_000_000:
            stamp /= 1000
        if datetime.fromtimestamp(stamp, beijing).date() == today:
            has_orders_today = True
    if not has_orders_today:
        return {'code': '0', 'message': '今日没有委托，未发布帖子。', 'data': {'skipped': True}}
    return api_request('/api/claw/mockTrading/newPost', {'text': text})


def main(argv=None):
    args = build_parser().parse_args(argv)
    intent = ''
    try:
        intent, endpoint, payload = build_request(args)
        require_env('MX_APIKEY')
        output_dir = resolve_output_dir(args.output_dir)
        diagnostic('mx_moni.' + intent, endpoint, 'submit')
        result = auto_post_at_close(payload['text']) if args.auto_post else api_request(endpoint, payload)
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S_%f')
        output_json = output_dir / f'mx_moni_{intent}_{timestamp}.json'
        output_txt = output_json.with_suffix('.txt')
        output_json.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
        output_txt.write_text(format_result(intent, result), encoding='utf-8')
        print(output_txt.read_text(encoding='utf-8'))
        print(f'结果已保存到：{output_json}\n{output_txt}')
        return 0 if result_succeeded(result) else 1
    except (ValueError, KeyError, TypeError, OverflowError, InvalidOperation, OSError, RuntimeError, requests.RequestException) as exc:
        diagnostic('mx_moni.' + intent, '', 'error', error_code=type(exc).__name__)
        print(f'[ERROR] {exc}', file=sys.stderr)
        return 1


def format_result(intent, result):
    """格式化输出结果"""
    if not isinstance(result, dict):
        return '请求失败：服务返回的内容不是 JSON 对象。'
    code = result.get('code')
    message = result.get('message', '')
    data = result.get('data', {})
    
    output = []
    output.append("=" * 50)
    
    if not result_succeeded(result):
        output.append(f"❌ 请求失败")
        output.append(f"代码: {code}")
        output.append(f"信息: {message}")
        if isinstance(data, dict):
            output.append(f"业务结果: {json.dumps(data, ensure_ascii=False)}")
        output.append("=" * 50)
        return '\n'.join(output)
    
    output.append(f"✅ 请求成功")
    output.append("")
    
    if intent == 'balance':
        # 资金查询结果
        rc = data.get('rc', 0)
        if rc != 0:
            output.append(f"⚠️  返回码: {rc}")
        total_assets = data.get('totalAssets', 0) / 1000  # 单位是厘，转换为元
        avail_balance = data.get('availBalance', 0) / 1000
        frozen_money = data.get('frozenMoney', 0) / 1000
        total_pos_value = data.get('totalPosValue', 0) / 1000
        total_pos_pct = data.get('totalPosPct', 0)
        nav = data.get('nav', 0)
        init_money = data.get('initMoney', 0) / 1000
        opr_days = data.get('oprDays', 0)
        acc_name = data.get('accName', '')
        acc_id = data.get('accID', '')
        
        output.append("===== 账户资金 =====")
        if acc_name:
            output.append(f"账户名称: {acc_name}")
        if acc_id:
            output.append(f"账户ID:    {acc_id}")
        output.append(f"总资产:     {total_assets:,.2f} 元")
        output.append(f"可用资金:   {avail_balance:,.2f} 元")
        output.append(f"冻结金额:   {frozen_money:,.2f} 元")
        output.append(f"总持仓市值: {total_pos_value:,.2f} 元")
        output.append(f"仓位比例:   {total_pos_pct:.2f}%")
        output.append(f"初始资金:   {init_money:,.2f} 元")
        if nav:
            output.append(f"单位净值:   {nav:.4f}")
        if opr_days:
            output.append(f"运作天数:   {opr_days}")
    
    elif intent == 'positions':
        # 持仓查询结果
        total_assets = data.get('totalAssets', 0) / 1000
        avail_balance = data.get('availBalance', 0) / 1000
        total_pos_value = data.get('totalPosValue', 0) / 1000
        pos_count = data.get('posCount', 0)
        total_profit = data.get('totalProfit', 0) / 1000
        
        output.append("===== 账户持仓 =====")
        output.append(f"总资产:     {total_assets:,.2f} 元")
        output.append(f"可用资金:   {avail_balance:,.2f} 元")
        output.append(f"总持仓市值: {total_pos_value:,.2f} 元")
        output.append(f"总盈亏:     {total_profit:,.2f} 元")
        output.append(f"持仓股票数量: {pos_count}")
        output.append("")
        
        pos_list = data.get('posList', [])
        if pos_list:
            output.append("===== 持仓明细 =====")
            output.append(f"{'股票名称':<10} {'代码':<6} {'持仓':>8} {'可用':>8} {'现价':>10} {'市值':>12} {'仓位%':>8} {'盈亏':>10}")
            output.append("-" * 80)
            for pos in pos_list:
                name = pos.get('secName', '')[:10]
                code = pos.get('secCode', '')
                count = pos.get('count', 0)
                avail = pos.get('availCount', 0)
                price = pos.get('price', 0) / (10 ** pos.get('priceDec', 2))
                value = pos.get('value', 0) / 1000
                pos_pct = pos.get('posPct', 0)
                profit = pos.get('profit', 0) / 1000
                output.append(f"{name:<10} {code:<6} {count:>8} {avail:>8} {price:>10.2f} {value:>12.2f} {pos_pct:>8.2f} {profit:>10.2f}")
    
    elif intent == 'orders':
        # 委托查询结果
        rc = data.get('rc', 0)
        total_num = data.get('totalNum', 0)
        orders = data.get('orders', [])
        
        output.append(f"===== 委托列表 =====")
        output.append(f"总委托数: {total_num}")
        output.append("")
        
        if orders:
            output.append(f"{'委托编号':<18} {'股票名称':<10} {'方向':<4} {'价格':>8} {'数量':>6} {'状态':<6}")
            output.append("-" * 60)
            status_map = {
                1: "未报", 2: "已报", 3: "部成", 4: "已成",
                5: "部成待撤", 6: "已报待撤", 7: "部撤", 8: "已撤",
                9: "废单", 10: "撤单失败"
            }
            drt_map = {1: "买入", 2: "卖出"}
            for order in orders[:20]:  # 只显示最近20条
                order_id = order.get('id', '')[:18]
                name = order.get('secName', '')[:10]
                drt = order.get('drt', 0)
                price = order.get('price', 0) / (10 ** order.get('priceDec', 2))
                count = order.get('count', 0)
                status = order.get('status', 0)
                output.append(f"{order_id:<18} {name:<10} {drt_map.get(drt, '?'):<4} {price:>8.2f} {count:>6} {status_map.get(status, '?'):<6}")
            if len(orders) > 20:
                output.append(f"... 还有 {len(orders) - 20} 条委托未显示")
    
    elif intent == 'newPost':
        if isinstance(data, dict) and data.get('skipped'):
            output.append(message)
            return '\n'.join(output)
        if code in ['0', 0, '200', 200]:
            output.append("🎉 发帖成功！")
            if isinstance(data, int) or isinstance(data, str):
                output.append(f"帖子ID: {data}")
            elif isinstance(data, dict) and data.get('postId'):
                output.append(f"帖子ID: {data['postId']}")
        else:
            output.append(f"❌ 发帖失败: {message}")
    
    elif intent in ['buy', 'sell']:
        if code in ['0', 0, '200', 200]:
            direction = "买入" if intent == 'buy' else "卖出"
            output.append(f"✅ {direction}委托已成功提交！")
            if data.get('orderId'):
                output.append(f"委托编号: {data['orderId']}")
        else:
            direction = "买入" if intent == 'buy' else "卖出"
            output.append(f"❌ {direction}委托失败: {message}")
    
    elif intent == 'cancel':
        if code in ['0', 0, '200', 200]:
            rc = data.get('rc', 0)
            rmsg = data.get('rmsg', '')
            cancel_count = data.get('cancelCount', 0)
            fail_count = data.get('failCount', 0)
            output.append(f"✅ 撤单完成: {rmsg}")
            output.append(f"成功撤单: {cancel_count} 笔")
            if fail_count > 0:
                output.append(f"失败: {fail_count} 笔")
                fail_list = data.get('failList', [])
                for fail in fail_list:
                    output.append(f"   {fail.get('orderID')}: {fail.get('rmsg')}")
        else:
            output.append(f"❌ 撤单失败: {message}")
    
    output.append("=" * 50)
    return '\n'.join(output)

if __name__ == '__main__':
    sys.exit(main())
